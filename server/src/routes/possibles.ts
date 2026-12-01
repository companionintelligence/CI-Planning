import Router from '@koa/router';
import { broadcast } from './sse.js';
import { logger } from '../lib/logger.js';
import { toApiList, taskToApi } from '../lib/serialize.js';
import { currentOwnerId } from '../lib/context.js';
import { listPossibles, promotePossible, mergePossible, dismissPossible, detectedPeopleByPossible } from '../services/possibles.js';
import { requiresReview, trustModeFor } from '../services/review-gate.js';
import { autoScheduleOnIngest, placeStartAnchoredTask } from '../engine/autoplan.js';
import { stage } from '../services/flight-plan.js';

/**
 * Possible-task inbox (ingest-produced items awaiting promote/dismiss). Phase W (Decision
 * 3): the read + promote + dismiss logic lives in services/possibles.ts so REST + GraphQL
 * share ONE owner-scoped implementation; these handlers are thin shells over it. The
 * service scopes by `proposed_owner_id` (the table's owner key, T4) — closing the
 * pre-extraction cross-tenant read-leak/IDOR. writeAudit fires inside the service; SSE
 * broadcast + the best-effort TM-5 auto-schedule stay here (transport-side), in that
 * order — matching the pre-extraction route exactly, so `possible:promoted` keeps a
 * lower sync_events seq than any placement broadcast auto-schedule triggers.
 */

export function possiblesRouter() {
  const router = new Router();

  // GET /api/possible-tasks[?review=1]
  // `review=1` narrows to the review-gated sources — the queue the client's task inbox
  // renders. Email is always in it; Companion Memory is in it unless the owner is
  // Hands-off, when Memory suggestions promote on their own. Without `review` the response
  // is unchanged, so every existing consumer (and the characterization snapshot) sees
  // exactly what it did.
  //
  // Also excludes fixture-sourced rows (agents/ingest.ts stamps source_payload.fixture
  // when GOOGLE_MODE=fixture — no real account connected): with no real inbox behind it
  // there is nothing genuine to suggest, and this queue must never present canned sample
  // mail as if it were a real suggestion. Fixture rows still exist in possible_tasks
  // (seed/test tooling reads them directly) — only this review-gated surface hides them.
  router.get('/api/possible-tasks', async (ctx) => {
    const { status = 'pending', review } = ctx.query as Record<string, string>;
    const owner = currentOwnerId();
    const rows = await listPossibles(owner, status);
    const mode = review ? await trustModeFor(owner) : undefined;
    const filtered = review
      ? rows.filter((r) => requiresReview(r.sourceKind, mode) && !(r.sourcePayload as { fixture?: boolean } | null)?.fixture)
      : rows;
    // 0151: who ingest recognised on each suggestion, so the owner sees it BEFORE
    // approving — the point of detecting at suggestion time rather than after.
    const people = await detectedPeopleByPossible(filtered.map((r) => r.id));
    ctx.body = {
      possibles: toApiList(filtered).map((row) => ({
        ...row,
        detected_people: people.get(row.id as string) ?? [],
      })),
    };
  });

  // POST /api/possible-tasks/:id/promote
  router.post('/api/possible-tasks/:id/promote', async (ctx) => {
    const owner = currentOwnerId();
    const id = ctx.params.id;
    const body = (ctx.request.body ?? {}) as Partial<{
      mode: 'task' | 'flight_plan' | 'schedule' | 'someday';
      title: string;
      due_at: string | null;
      priority: number;
      estimated_minutes: number | null;
      scheduled_for: string | null;
      task_time: string | null;
    }>;
    const explicitMode = body.mode !== undefined;
    const mode = body.mode ?? 'task';
    if (!['task', 'flight_plan', 'schedule', 'someday'].includes(mode)) {
      ctx.status = 422;
      ctx.body = { error: 'mode must be task, flight_plan, schedule, or someday' };
      return;
    }
    if (mode === 'schedule' && (!body.scheduled_for || !/^\d{4}-\d{2}-\d{2}$/.test(body.scheduled_for))) {
      ctx.status = 422;
      ctx.body = { error: 'scheduled_for must be a local date in YYYY-MM-DD format' };
      return;
    }
    if (mode === 'schedule' && body.task_time != null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.task_time)) {
      ctx.status = 422;
      ctx.body = { error: 'task_time must use HH:mm format' };
      return;
    }
    const overrides = {
      title: body.title,
      due_at: body.due_at,
      priority: body.priority,
      estimated_minutes: body.estimated_minutes,
      scheduled_for: body.scheduled_for,
      task_time: body.task_time,
    };
    if (mode === 'flight_plan') {
      overrides.scheduled_for = null;
      overrides.task_time = null;
    } else if (mode === 'someday') {
      overrides.due_at = null;
      overrides.scheduled_for = null;
      overrides.task_time = null;
      overrides.estimated_minutes = null;
      overrides.priority = 5;
    }
    const res = await promotePossible(owner, id, overrides);
    if (!res.ok) { ctx.status = 404; ctx.body = { error: 'not found' }; return; }
    const out = taskToApi(res.task);
    broadcast(owner, 'possible:promoted', { id, task: out });
    // Best-effort placement — a hiccup must not fail the promote. Runs AFTER the
    // broadcast (see module docstring). AB1: a task with a START intent is placed at
    // it in ANY trust mode (the user/suggestion stated the day — honoring it is not
    // engine autonomy); a start-less task keeps the TM-5 trust-gated hands-off
    // auto-block (estimate-bearing only; no-op in Cautious/Balanced).
    let flightPlanAdded = false;
    if (mode === 'flight_plan') {
      const staged = await stage(owner, { taskId: res.taskId });
      if (staged.ok) {
        flightPlanAdded = true;
        broadcast(owner, 'flight_plan:updated', { added: staged.added });
      } else {
        logger.warn('promote: task created but flight-plan staging failed', { owner, taskId: res.taskId, reason: staged.error });
      }
    }
    let placement: Awaited<ReturnType<typeof placeStartAnchoredTask>> | undefined;
    try {
      if (res.task.scheduledFor) placement = await placeStartAnchoredTask(owner, res.taskId);
      else if (mode === 'task') await autoScheduleOnIngest(owner, { requireEstimate: true });
    } catch (err) {
      // Best-effort — promote already succeeded; surface the reason so a placement
      // regression is diagnosable rather than silently invisible.
      logger.warn('promote: post-promote placement failed', { owner, taskId: res.taskId, err: (err as Error).message });
    }
    ctx.status = 201;
    ctx.body = explicitMode ? { task: out, flight_plan_added: flightPlanAdded, placement } : { task: out };
  });

  // POST /api/possible-tasks/:id/merge — explicitly merge a suggestion into an
  // existing task selected by the owner. The merge service preserves the existing
  // task's status, title, schedule, and calendar placement.
  router.post('/api/possible-tasks/:id/merge', async (ctx) => {
    const owner = currentOwnerId();
    const id = ctx.params.id;
    const body = (ctx.request.body ?? {}) as { task_id?: string };
    if (!body.task_id) { ctx.status = 400; ctx.body = { error: 'task_id is required' }; return; }
    const res = await mergePossible(owner, id, body.task_id);
    if (!res.ok) { ctx.status = 404; ctx.body = { error: 'possible task or active task not found' }; return; }
    const task = taskToApi(res.task);
    broadcast(owner, 'possible:promoted', { id, task });
    broadcast(owner, 'task:updated', { id: res.taskId, task });
    ctx.body = { task };
  });

  // POST /api/possible-tasks/:id/dismiss
  router.post('/api/possible-tasks/:id/dismiss', async (ctx) => {
    const owner = currentOwnerId();
    const id = ctx.params.id;
    const res = await dismissPossible(owner, id);
    if (!res.ok) { ctx.status = 404; ctx.body = { error: 'not found' }; return; }
    broadcast(owner, 'possible:dismissed', { id });
    ctx.body = { ok: true };
  });

  return router;
}
