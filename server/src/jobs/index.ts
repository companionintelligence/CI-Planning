import { Cron } from 'croner';
import { store } from '../db/store.js';
import { generateRecurrences } from '../engine/recurrence-generate.js';
import { fillFlightPlanCandidates, autoScheduleOnIngest } from '../engine/autoplan.js';
import { sweepMissedBlocks, requestReplan } from '../engine/auto-defense.js';
import { reviewAndReschedule } from '../engine/review.js';
import { fireDueReminders } from '../engine/reminders.js';
import { ingestEmails, ingestEvents, type IngestResult } from '../agents/ingest.js';
import { createGoogleClient } from '../mcp/google.js';
import { googleAccounts } from '../connectors/index.js';
import { suggestFromMemory } from '../agents/memory-suggest.js';
import { syncToMemory } from '../services/memory.js';
import { promotePossibles, dedupePossibles, surfaceOverdue } from '../agents/groom.js';
import { broadcast } from '../routes/sse.js';
import { logger } from '../lib/logger.js';
import { runWithOwner, currentOwnerId, SYSTEM_OWNER } from '../lib/context.js';
import { SCOPE_READ, SCOPE_WRITE, SCOPE_ADMIN } from '../lib/auth/types.js';
import { writeAudit } from '../lib/audit.js';
import { snapshot, pruneOldSnapshots, backupDir } from '../lib/backup.js';
import { tagUntaggedTasks } from '../services/auto-tag.js';
import { enrichRecentTasks } from '../services/task-enrich.js';
import { syncAll } from '../agents/sync.js';
import { advanceObjectives } from './advance-objectives.js';
import { calibrateEstimates } from './calibrate-estimates.js';
import { calibrateTriality } from '../services/triality-learning.js';
import { calibrateClassification } from '../services/classification-learning.js';
import { calibrateDismissals } from '../services/dismissal-learning.js';
import { ollamaScorer } from '../services/classification-score.js';
import { calibratePlacement, MAX_PREFERENCE_KEYS } from '../services/placement-learning.js';
import { calibratePlanLoop } from '../services/plan-loop-learning.js';
import { snapshotBalanceWeek } from '../services/balance-snapshot.js';
import { freezeStars } from './freeze-stars.js';
import { resetRoutineTasks } from './reset-routines.js';
import { config } from '../lib/config.js';
import { gmailLiveAllowed } from '../mcp/gmail-flag.js';
import { join } from 'node:path';

export interface JobOutcome {
  itemsCreated: number;
  itemsUpdated: number;
  log: string;
}

/** FTUE · T12 (#348) — what `runJob` hands back to a caller that awaits it. */
export interface JobRunResult extends JobOutcome {
  kind: string;
  status: string;
}

/** Options on a single run that leave what the job does untouched. */
export interface RunOpts {
  /**
   * Put in front of the run's log line, whether it finished or failed, so the Jobs view
   * says why a run happened off schedule. jobs/catch-up.ts is the only caller that sets it.
   */
  logPrefix?: string;
}

/**
 * TM-5 — best-effort auto-block after a promote. In the Hands-off trust mode this stages
 * the newly-promoted, estimate-bearing tasks and places them (zero-click); a no-op in
 * Cautious/Balanced. Wrapped so a placement hiccup never turns a successful promotion into
 * a failed job — the tasks are already promoted; we just couldn't block them this pass.
 */
async function autoBlockAfterPromote(): Promise<number> {
  try {
    return (await autoScheduleOnIngest(currentOwnerId(), { requireEstimate: true }))?.blocksCreated ?? 0;
  } catch (err) {
    logger.error('auto-block after promote failed', { err: (err as Error).message });
    return 0;
  }
}

/** Zeroed ingest counters — the per-account loop below sums into this. */
function emptyIngestTotals(): IngestResult {
  return { itemsProcessed: 0, possiblesCreated: 0, possiblesUpdated: 0, blocksCreated: 0, promoted: 0, duplicates: 0, failed: 0, deferred: 0 };
}

function addIngestTotals(a: IngestResult, b: IngestResult): IngestResult {
  return {
    itemsProcessed: a.itemsProcessed + b.itemsProcessed,
    possiblesCreated: a.possiblesCreated + b.possiblesCreated,
    possiblesUpdated: a.possiblesUpdated + b.possiblesUpdated,
    blocksCreated: a.blocksCreated + b.blocksCreated,
    promoted: a.promoted + b.promoted,
    duplicates: a.duplicates + b.duplicates,
    failed: a.failed + b.failed,
    deferred: a.deferred + b.deferred,
  };
}

/** Execute a single job kind. Returns counts + a human-readable log line. */
async function execute(kind: string): Promise<JobOutcome> {
  switch (kind) {
    case 'ingest_gmail': {
      if (config.google.mode === 'off') {
        return { itemsCreated: 0, itemsUpdated: 0, log: 'Google integration off (GOOGLE_MODE unset) — skipped' };
      }
      if (!gmailLiveAllowed()) {
        return { itemsCreated: 0, itemsUpdated: 0, log: 'Gmail ingest skipped — set CP_GOOGLE_ENABLE_GMAIL=true to enable in live mode' };
      }
      // Live mode ingests ONLY the owner's connected accounts (same posture as
      // sync_calendar via getConnectors): no connection ⇒ clean no-op, and each
      // account gets its own client/watermark instead of the env-default 'primary'.
      // Fixture mode (explicit dev/demo opt-in) keeps the single canned client.
      let r = emptyIngestTotals();
      if (config.google.mode === 'live') {
        const accounts = await googleAccounts();
        if (accounts.length === 0) {
          return { itemsCreated: 0, itemsUpdated: 0, log: 'No Google account connected — skipped (connect one in Settings)' };
        }
        for (const account of accounts) {
          // finally-close: the live client owns an MCP child process holding a bearer
          // token; this job runs every 30 minutes per account, so skipping the close
          // leaks one child per run for the lifetime of the server.
          const client = createGoogleClient({ account });
          try {
            r = addIngestTotals(r, await ingestEmails(client, { account }));
          } finally {
            await client.close();
          }
        }
      } else {
        r = addIngestTotals(r, await ingestEmails());
      }
      const placed = await autoScheduleOnIngest(); // D1: schedule mode places tag-matched in the background; no-op in suggest
      return {
        itemsCreated: r.possiblesCreated,
        itemsUpdated: r.possiblesUpdated,
        // Email is review-gated: nothing is auto-promoted, so the log says "awaiting
        // review" rather than claiming a promotion count that is now always 0.
        log: `Processed ${r.itemsProcessed} emails → ${r.possiblesCreated} new suggestion(s) awaiting review, ${r.possiblesUpdated} updated (${r.duplicates} duplicate(s))${r.failed ? `, ${r.failed} failed` : ''}${r.deferred ? `, ${r.deferred} deferred (Ollama unavailable — retried next run)` : ''}${placed ? `; auto-placed ${placed.blocksCreated ?? 0}` : ''}`,
      };
    }
    case 'ingest_gcal': {
      // WP5: ingest no longer creates meeting blocks or auto-places. It only produces
      // possibles; the locked meeting mirror + placement live in sync_calendar now (so
      // placement packs around freshly-synced meeting obstacles, not stale ones).
      if (config.google.mode === 'off') {
        return { itemsCreated: 0, itemsUpdated: 0, log: 'Google integration off (GOOGLE_MODE unset) — skipped' };
      }
      let r = emptyIngestTotals();
      if (config.google.mode === 'live') {
        const accounts = await googleAccounts();
        if (accounts.length === 0) {
          return { itemsCreated: 0, itemsUpdated: 0, log: 'No Google account connected — skipped (connect one in Settings)' };
        }
        for (const account of accounts) {
          const client = createGoogleClient({ account });
          try {
            r = addIngestTotals(r, await ingestEvents(client));
          } finally {
            await client.close();
          }
        }
      } else {
        r = addIngestTotals(r, await ingestEvents());
      }
      return {
        itemsCreated: r.possiblesCreated,
        itemsUpdated: r.possiblesUpdated,
        log: `Processed ${r.itemsProcessed} events → ${r.possiblesCreated} new possibles; auto-promoted ${r.promoted} (${r.duplicates} duplicate(s))${r.failed ? `, ${r.failed} failed` : ''}${r.deferred ? `, ${r.deferred} deferred (Ollama unavailable — retried next run)` : ''}`,
      };
    }
    case 'memory_suggest': {
      // AA1: pull the next-48h CI-Server memory graph and stage inbox suggestions.
      // Gated inside the agent (memory_pull_enabled + connector availability), so a
      // flag-off / creds-less owner is a logged no-op, never an error.
      const r = await suggestFromMemory();
      if (r.status !== 'ran') {
        return {
          itemsCreated: 0,
          itemsUpdated: 0,
          log: r.status === 'flag_off' ? 'Memory pull disabled — skipped' : 'Companion Memory unavailable — skipped',
        };
      }
      return {
        itemsCreated: r.created,
        itemsUpdated: r.updated,
        log: `Pulled ${r.pulled} upcoming memory event(s) → ${r.created} new, ${r.updated} refreshed suggestion(s); ${r.promoted} promoted (Hands-off only; otherwise waiting in the inbox)${r.failed ? `, ${r.failed} failed` : ''}; skipped ${r.skippedDismissed} dismissed, ${r.skippedCap} over cap`,
      };
    }
    case 'push_memory': {
      // AA4: one-way push of the owner's completed tasks / habits / reflections to
      // CI-Server. Gated inside syncToMemory (memory_sync_enabled + connection +
      // creds), so a flag-off / not-connected / creds-less owner is a clean no-op
      // log, never an error. itemsUpdated = total events pushed this pass.
      const r = await syncToMemory(currentOwnerId());
      if (!r.ok) {
        const why =
          r.reason === 'disabled'
            ? 'Memory sync disabled'
            : r.reason === 'not_connected'
              ? 'Companion Memory not connected'
              : 'Companion Memory unavailable';
        return { itemsCreated: 0, itemsUpdated: 0, log: `${why} — skipped` };
      }
      const c = r.counts;
      const pushed = c.completed + c.habits + c.reflections;
      // Fixture mode does no network — its "ingested" tally is simulated. Say so,
      // rather than logging a push that never left the box. (transport comes from the
      // sync result itself, so the log can't diverge from what the service actually did.)
      const log =
        r.transport === 'fixture'
          ? `Fixture mode — simulated push of ${pushed} event(s) (${c.completed} completed, ${c.habits} habit(s), ${c.reflections} reflection(s)); nothing sent to CI-Server`
          : `Pushed ${pushed} event(s) (${c.completed} completed, ${c.habits} habit(s), ${c.reflections} reflection(s)) → ingested ${c.ingested}, duplicate ${c.duplicate}, rejected ${c.rejected}`;
      return { itemsCreated: 0, itemsUpdated: pushed, log };
    }
    case 'promote_possibles': {
      // AF-3: the standalone cron row was retired (0118; nightly_grooming subsumes it),
      // but the kind stays executable for manual runs. Promotion is unconditional now.
      // AF-CU1: owner-scoped — the fan-out (or manual run) sweeps only this owner's
      // rows. NULL-owner legacy rows are claimed deterministically by the DEFAULT
      // owner's run only (claimLegacy), never by whichever owner happens to run first.
      const owner = currentOwnerId();
      const r = await promotePossibles(owner, { claimLegacy: owner === SYSTEM_OWNER });
      const blocked = await autoBlockAfterPromote();
      return { itemsCreated: r.promoted, itemsUpdated: 0, log: `Promoted ${r.promoted}${r.failed ? `, ${r.failed} failed` : ''}${blocked ? `; auto-blocked ${blocked}` : ''}` };
    }
    case 'nightly_grooming': {
      // AF-3: producers auto-promote at ingestion, so dedupe is usually a no-op here
      // and promote is the straggler SWEEPER (unconditional — no trust gate/threshold).
      // AF-CU1: all three sweeps are owner-scoped — this kind fans out per owner, so an
      // unscoped pass would let the first owner's run process (and be credited for)
      // every owner's rows. NULL-owner legacy rows: default owner's run only (claimLegacy).
      const owner = currentOwnerId();
      // TWO dedupe passes, partitioned by review gate. Without the 'review' pass the
      // inbox queue never gets semantic dedupe at all; without the partition, a lingering
      // pending review row can mark a NEWER auto-pool row duplicate (rows sort id ASC and
      // uuid7 is time-ordered). See dedupePossibles' docstring.
      const dedupeAuto = await dedupePossibles({ owner, scope: 'auto' });
      const dedupeReview = await dedupePossibles({ owner, scope: 'review' });
      const dedupe = {
        duplicates: dedupeAuto.duplicates + dedupeReview.duplicates,
        available: dedupeAuto.available && dedupeReview.available,
      };
      const overdue = await surfaceOverdue(owner);
      const promote = await promotePossibles(owner, { claimLegacy: owner === SYSTEM_OWNER });
      const blocked = await autoBlockAfterPromote();
      return {
        itemsCreated: promote.promoted,
        itemsUpdated: dedupe.duplicates + overdue,
        log: `Dedupe: ${dedupe.duplicates} dup (embeddings ${dedupe.available ? 'on' : 'off'}); bumped ${overdue} overdue; promoted ${promote.promoted}${promote.failed ? `, ${promote.failed} failed` : ''}${blocked ? `; auto-blocked ${blocked}` : ''}`,
      };
    }
    case 'auto_schedule': {
      // Retired (Phase G): Auto no longer packs the backlog into the day. Repurposed
      // to *propose* open-task candidates into the flight-plan; placement is
      // user-triggered via POST /api/auto/run. See engine/autoplan.ts.
      const added = await fillFlightPlanCandidates();
      // B2 safety net: sweep blocks whose planned time passed without being started,
      // mark them missed, re-stage the work, and request a reactive reflow (debounced,
      // toggle-gated) so the missed task gets re-placed into the remaining day.
      const swept = await sweepMissedBlocks();
      if (swept.skipped > 0) requestReplan('missed');
      return {
        itemsCreated: added,
        itemsUpdated: swept.skipped,
        log: `Proposed ${added} candidates into the flight-plan; swept ${swept.skipped} missed block(s) (re-queued ${swept.requeued})`,
      };
    }
    case 'generate_recurrences': {
      const r = await generateRecurrences();
      return {
        itemsCreated: r.created,
        itemsUpdated: r.missed,
        log: `Materialized ${r.created} instances across ${r.templates} templates; flagged ${r.missed} missed habits`,
      };
    }
    case 'review_day': {
      // 01:00 — review the day that just closed. EVERY missed task auto-defers
      // (+1/3/7 backoff, unified 2026-07-20); stuck 'missed' one-offs are revived;
      // hands_off owners get reopened tasks placed into their new day right away.
      // Open tasks with no future blocks are re-staged into the flight plan.
      const r = await reviewAndReschedule();
      return {
        itemsCreated: r.restaged,
        itemsUpdated: r.deferred + r.revived,
        log: `Reviewed ${r.missed} missed → ${r.deferred} auto-deferred, ${r.revived} revived, ${r.placed} placed; re-staged ${r.restaged}`,
      };
    }
    case 'fire_reminders': {
      // 1-minute tick (0044). Claim-by-UPDATE fires each due reminder exactly once;
      // delivery is in-app SSE (per row owner) + Web Push, push-failure → in-app.
      const fired = await fireDueReminders();
      return { itemsCreated: 0, itemsUpdated: fired, log: `Fired ${fired} reminder(s)` };
    }
    case 'tag_tasks': {
      // Hourly pass: tag every untagged top-level open task for the current owner.
      // Shared code path with the AllTasks Auto-tag button so both stay in sync.
      const r = await tagUntaggedTasks(currentOwnerId());
      return { itemsCreated: 0, itemsUpdated: r.tagged, log: r.log };
    }
    case 'enrich_tasks': {
      // Nightly memory pass: fill description + direction for recent under-described
      // tasks. Shared code path with the per-task enrich button. Skips honestly (and
      // cheaply) when MEMORY_MODE is unset — the log says so rather than reporting 0.
      const r = await enrichRecentTasks(currentOwnerId());
      return { itemsCreated: 0, itemsUpdated: r.enriched, log: r.log };
    }
    case 'sync_calendar': {
      // Same honest skip the ingest jobs have — getConnectors() also gates itself on
      // mode 'off' (defense in depth), but a skip here logs WHY nothing synced.
      if (config.google.mode === 'off') {
        return { itemsCreated: 0, itemsUpdated: 0, log: 'Google integration off (GOOGLE_MODE unset) — skipped' };
      }
      const results = await syncAll();
      const totals = results.reduce(
        (acc, r) => ({
          created: acc.created + r.created,
          updated: acc.updated + r.updated,
          deleted: acc.deleted + r.deleted,
          conflicts: acc.conflicts + r.conflicts,
          errors: acc.errors + r.errors.length,
        }),
        { created: 0, updated: 0, deleted: 0, conflicts: 0, errors: 0 },
      );
      // Fail loudly when EVERY connector failed. Previously the reducer ignored
      // r.errors entirely, so a wholly dead integration returned status 'done' with
      // all-zero counts — indistinguishable from "nothing to sync", which is how a
      // broken calendar can look healthy in the Jobs UI indefinitely. A partial
      // failure still reports done (some work landed) but names the failures.
      const failed = results.filter((r) => r.errors.length > 0);
      if (results.length > 0 && failed.length === results.length) {
        throw new Error(
          `all ${results.length} calendar connector(s) failed: ` +
            failed.map((r) => `${r.provider}/${r.account}: ${r.errors[0]}`).join('; '),
        );
      }
      // WP5: place AFTER inbound so the Auto engine packs around the freshly-synced meeting
      // obstacles (the locked inbound blocks applyInbound just created). D1: no-op in suggest.
      const placed = await autoScheduleOnIngest();
      // B2: a calendar change shifts the day's obstacles — request a reactive reflow so
      // existing task blocks re-pack around the new meetings (debounced, toggle-gated).
      if (totals.created + totals.updated + totals.deleted > 0) requestReplan('calendar');
      return {
        itemsCreated: totals.created,
        itemsUpdated: totals.updated + totals.deleted,
        log: `Synced ${results.length} connector(s): ${totals.created} created, ${totals.updated} updated, ${totals.deleted} deleted, ${totals.conflicts} conflicts${totals.errors ? `, ${totals.errors} error(s) on ${failed.length} connector(s)` : ''}${placed ? `; auto-placed ${placed.blocksCreated ?? 0}` : ''}`,
      };
    }
    case 'snapshot_db': {
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = join(backupDir, `companion-${ts}.db`);
      await snapshot(dest);
      pruneOldSnapshots(backupDir, config.snapshotRetain);
      return { itemsCreated: 1, itemsUpdated: 0, log: `snapshot → ${dest}` };
    }
    case 'prune_sync_events': {
      // Phase L: delete sync_events rows older than 30 days. Devices offline longer
      // than that receive sync:resync and do a full refetch anyway, so older rows
      // serve no catch-up purpose. Retention is age-based + per-row, so prune ALL
      // owners in one pass (T3: this kind runs once globally, not per owner — the
      // old owner-scoped predicate would have left every non-first owner's rows to
      // grow unbounded under multi-tenant).
      const { changes } = await store()
        .prepare(`DELETE FROM sync_events WHERE at < datetime('now', '-30 days')`)
        .run();

      // audit_log has NO equivalent retention, deliberately: routes/backup.ts excludes
      // it from export/restore precisely because it is meant to be a permanent,
      // host-local record ("a restore must not fabricate historical actor history") —
      // pruning it by age the way sync_events is pruned would defeat that purpose, so
      // this does not do that. But a permanently-growing, permanently-unpruned table
      // with NO visibility anywhere is its own risk. This daily maintenance pass is an
      // operator's natural place to notice it creeping, long before it becomes a real
      // problem — the count rides along in the SAME log line sync_events' own pruning
      // already writes to the Jobs view, at no extra job/cron/schedule of its own.
      const auditRow = await store().prepare(`SELECT COUNT(*) AS n FROM audit_log`).get<{ n: number }>();
      const auditCount = auditRow?.n ?? 0;
      // 1,000,000 is not an incident threshold — it is "large enough that a human
      // should look, not large enough that anything is actually broken yet." A daily
      // INFO line is easy to scroll past for months; this WARN is the version an
      // operator watching logs is more likely to actually notice.
      if (auditCount > 1_000_000) {
        logger.warn('audit_log has grown past 1,000,000 rows with no retention policy', { rows: auditCount });
      }

      return {
        itemsCreated: 0,
        itemsUpdated: changes,
        log: `Pruned ${changes} sync_event row(s) older than 30 days; audit_log now has ${auditCount} row(s) (unpruned by design)`,
      };
    }
    case 'purge_objectives': {
      // Reap objectives whose 48h "delete permanently" window has expired (0129/0130).
      // GLOBAL, not per-owner: purge_after is an absolute UTC deadline with no owner-tz
      // dependency, so this is the prune_sync_events shape — owner-scoping this kind of
      // age-based retention was a bug there, and would be here.
      //
      // The whole archived subtree shares a purge_after (requestPurge stamps across
      // archive_root_id), so it goes atomically. That matters: objectives.parent_id is
      // ON DELETE SET NULL, so purging a parent while a child survived would silently
      // re-root the child at top level, 48h later, with no user action.
      //
      // Zero rows is the normal case and must NOT throw — runJob would mark the run
      // red. Deletions are reported in itemsUpdated (prune_sync_events precedent).
      const { changes } = await store()
        .prepare(`DELETE FROM objectives WHERE purge_after IS NOT NULL AND purge_after < ?`)
        .run(new Date().toISOString());
      return { itemsCreated: 0, itemsUpdated: changes, log: `Purged ${changes} objective(s) past the reversal window` };
    }
    case 'advance_objectives': {
      const r = await advanceObjectives();
      return {
        itemsCreated: r.nominated,
        itemsUpdated: r.skipped,
        log: `Nominated ${r.nominated} objective next-action task(s); skipped ${r.skipped}`,
      };
    }
    case 'calibrate_triality': {
      // §6b — bounded batch learning. Owner-scoped (see OWNER_SCOPED_KINDS): the
      // cron fans this out per owner, and each pass reads only that owner's log.
      // A cron/agent write, so it deliberately does NOT stamp owner attribution
      // (WHO rule, owner ruling 2026-07-16).
      const r = await calibrateTriality(currentOwnerId(), new Date());
      const label = r.slotsWritten > 0
        ? `${r.slotsWritten} slot(s) tuned from ${r.outcomeRows} outcome(s)`
        : `no slot cleared the ${r.floor}-outcome floor (${r.outcomeRows} outcome(s)) — defaults stand`;
      return { itemsCreated: 0, itemsUpdated: r.slotsWritten, log: `Triality calibration: ${label}` };
    }
    case 'calibrate_classification': {
      // Phase 8 — bounded batch learning for the parse/classify LLM. Owner-scoped
      // (see OWNER_SCOPED_KINDS): every read filters on the owner, and evidence is
      // never pooled across owners. A cron/agent write, so it deliberately does NOT
      // stamp owner attribution (WHO rule, owner ruling 2026-07-16).
      const owner = currentOwnerId();
      // No Ollama ⇒ no scorer ⇒ the index is still rebuilt from durable evidence and
      // accuracy is recorded as "not measured". Learning does not require the model;
      // only MEASURING it does.
      const r = await calibrateClassification(owner, new Date(), { scoreFn: await ollamaScorer(owner) });
      const indexed = r.fields.reduce((n, f) => n + f.indexed, 0);
      const parts = r.fields.map((f) =>
        f.indexed === 0
          ? `${f.field}: ${f.corrections} correction(s), under the ${r.floor} floor — stock prompt stands`
          : `${f.field}: ${f.indexed} exemplar(s) from ${f.corrections} correction(s)` +
            (f.reused ? `, ${f.reused} reused` : '') +
            (f.accuracy == null ? ', accuracy not measured' : `, ${Math.round(f.accuracy * 100)}% on ${f.heldOut} held out`),
      );
      return { itemsCreated: 0, itemsUpdated: indexed, log: `Classification calibration — ${parts.join('; ')}` };
    }
    case 'snapshot_balance': {
      // Balance-targets wave, ticket 6 — durable-evidence stage. Owner-scoped (see
      // OWNER_SCOPED_KINDS): freezes only this owner's previous completed week. A
      // cron/agent write, so it deliberately does NOT stamp owner attribution (WHO
      // rule, owner ruling 2026-07-16).
      const r = await snapshotBalanceWeek(currentOwnerId(), new Date());
      return { itemsCreated: r.rows, itemsUpdated: 0, log: `Balance snapshot: ${r.rows} row(s) for week ${r.weekStart}` };
    }
    case 'calibrate_dismissals': {
      // Close-loop wave, ticket 3 — bounded batch learning over dismissal evidence.
      // Owner-scoped (see OWNER_SCOPED_KINDS): every read filters on the owner, and
      // evidence is never pooled across owners. A cron/agent write, so it
      // deliberately does NOT stamp owner attribution (WHO rule, owner ruling
      // 2026-07-16).
      const r = await calibrateDismissals(currentOwnerId(), new Date());
      const log = r.indexed === 0
        ? `${r.settled} settled dismissal(s), under the ${r.floor} floor — no exemplars written`
        : `${r.indexed} exemplar(s) from ${r.settled} settled dismissal(s)`;
      // The rate row this run just wrote, so the Jobs view says how noisy the suggestion
      // stream was without opening Settings → Learning. Null is "nothing decided", not 0%.
      const rate = r.rate.rate == null
        ? `noise rate not measured (nothing decided in the last ${r.rate.periodDays} days)`
        : `noise rate ${Math.round(r.rate.rate * 100)}% (${r.rate.dismissed} of ${r.rate.decided} decided dismissed, last ${r.rate.periodDays} days)`;
      return { itemsCreated: 0, itemsUpdated: r.indexed, log: `Dismissal calibration — ${log}; ${rate}` };
    }
    case 'calibrate_estimates': {
      const r = await calibrateEstimates();
      const label = r.bias_ratio != null
        ? `bias_ratio=${r.bias_ratio.toFixed(2)} (n=${r.sample_count})`
        : 'no timed tasks yet';
      const scoped = r.scopes != null ? `, ${r.scopes} scope(s)` : '';
      return { itemsCreated: 0, itemsUpdated: r.sample_count, log: `Estimate calibration: ${label}${scoped}` };
    }
    case 'calibrate_placement': {
      // Placement-learning wave, ticket 4 — bounded batch learning over placement_log.
      // Owner-scoped (see OWNER_SCOPED_KINDS): every read filters on the owner, and
      // evidence is never pooled across owners. A cron/agent write, so it deliberately
      // does NOT stamp owner attribution (WHO rule, owner ruling 2026-07-16).
      const r = await calibratePlacement(currentOwnerId(), new Date());
      const parts = r.keys.map((k) => {
        switch (k.reason) {
          case 'written':
            return `${k.slotKey}: ${k.decided} decided, ${k.corrections} correction(s), band ${k.p25}-${k.p75}h`;
          case 'below-floor':
            return `${k.slotKey}: ${k.corrections} correction(s), under the ${r.floor} floor — stock scheduler stands`;
          case 'band-too-wide':
            return `${k.slotKey}: ${k.decided} decided, ${k.corrections} correction(s), spread too wide — no preference`;
          case 'capped':
            return `${k.slotKey}: ${k.decided} decided, ${k.corrections} correction(s), eligible but ranked past the top ${MAX_PREFERENCE_KEYS} keys this run`;
        }
      });
      const written = r.keys.filter((k) => k.written).length;
      return {
        itemsCreated: 0,
        itemsUpdated: written,
        log: parts.length > 0 ? `Placement calibration — ${parts.join('; ')}` : 'Placement calibration: no placement evidence yet',
      };
    }
    case 'calibrate_plan_loop': {
      // Phase M §A0 — the weekly deterministic BATCH pass over `plan_loop_runs`.
      // Owner-scoped (see OWNER_SCOPED_KINDS): every read filters on the owner, and
      // evidence is never pooled across owners. Pure SQL aggregation — no Ollama, no
      // audit_log read. A cron/agent write, so it deliberately does NOT stamp owner
      // attribution (WHO rule, owner ruling 2026-07-16).
      const r = await calibratePlanLoop(currentOwnerId(), new Date());
      // passRate/avgIterations are never null here: calibratePlanLoop only pushes a
      // stage entry from a non-empty GROUP BY row (runs >= 1), so both are always
      // real numbers — the `!` documents that guarantee rather than masking a null
      // with a misleading 0%/0.0 that would otherwise look like a real measurement.
      const parts = r.stages.map((s) =>
        `${s.stage}: ${s.runs} run(s), ${Math.round(s.passRate! * 100)}% pass, ` +
          `${s.escaped} escape(s), avg ${s.avgIterations!.toFixed(1)} iteration(s)` +
          (s.topDefects.length > 0
            ? `; most flagged: ${s.topDefects.map((d) => `${d.rule} (${d.revisions} of ${s.revisions} revision(s))`).join(', ')}`
            : '; no rule flagged'),
      );
      const label = parts.length > 0 ? parts.join('; ') : 'no runs in the last 7 days — nothing to measure';
      return { itemsCreated: 0, itemsUpdated: r.stages.length, log: `Plan-loop stats — ${label}` };
    }
    case 'freeze_stars': {
      // Freezing is an INSERT (first-freeze-wins): a create, or a no-op if the
      // day was already frozen — never an update. Report counters accordingly.
      const r = await freezeStars();
      return {
        itemsCreated: r.created ? 1 : 0,
        itemsUpdated: 0,
        log: r.created
          ? `Froze day stars for ${r.date}: ${r.total}/5`
          : `Day stars for ${r.date} already frozen (${r.total}/5) — no-op`,
      };
    }
    case 'reset_routines': {
      // Midnight: Routine tasks are a repeatable checklist — never archived. Flip any
      // completed routine member back to open so the routine is fresh for the new day.
      const r = await resetRoutineTasks();
      return { itemsCreated: 0, itemsUpdated: r.reset, log: `Reset ${r.reset} completed routine task(s) to open` };
    }
    default:
      return { itemsCreated: 0, itemsUpdated: 0, log: `Unknown job kind '${kind}'` };
  }
}

/**
 * Run a job by kind, recording a job_runs row and broadcasting start/finish over SSE.
 *
 * Refuses to start when this (kind, owner) is already running — see `runInFlight`. The
 * refusal opens no run row and emits no SSE, exactly like the tick-level skip: a run that
 * did not happen must not appear in the Jobs view as one that did.
 */
export async function runJob(kind: string, opts: RunOpts = {}): Promise<JobRunResult> {
  const owner = currentOwnerId();
  const runKey = `${kind}:${owner}`;
  if (runInFlight.has(runKey)) {
    logger.warn(`Job ${kind} skipped — a run is already in progress for this owner`, { owner });
    return skippedRun(kind, 'skipped — a run of this job is already in progress');
  }
  runInFlight.add(runKey);
  try {
    return await runJobInner(kind, opts);
  } finally {
    runInFlight.delete(runKey);
  }
}

async function runJobInner(kind: string, opts: RunOpts): Promise<JobRunResult> {
  const startedAt = new Date().toISOString();
  const run = await store()
    .prepare(
      `INSERT INTO job_runs (id, job_id, started_at, status)
       SELECT uuid7(), id, ?, 'running' FROM scheduled_jobs WHERE kind = ? RETURNING id`
    )
    .get<{ id: string }>(startedAt, kind);

  broadcast(currentOwnerId(), 'job:started', { kind, startedAt });

  let status = 'done';
  let outcome: JobOutcome = { itemsCreated: 0, itemsUpdated: 0, log: '' };

  try {
    outcome = await execute(kind);
    // Audit under the owner this run is bound to (the cron fans owner-scoped kinds
    // out per owner via runWithOwner), not a hardcoded SYSTEM_OWNER.
    writeAudit({ ownerId: currentOwnerId(), actor: 'system', action: 'job', entity: `job:${kind}` });
  } catch (err) {
    status = 'error';
    outcome.log = (err as Error).message;
    logger.error(`Job ${kind} failed`, { err: outcome.log });
  }
  // Prefixed here, after the try/catch, so the done and the error path both carry it and
  // the row, the job:run payload and the return value all agree without a second UPDATE.
  if (opts.logPrefix) outcome.log = opts.logPrefix + outcome.log;

  const finishedAt = new Date().toISOString();
  if (run) {
    await store()
      .prepare(
        `UPDATE job_runs SET finished_at = ?, status = ?, items_created = ?, items_updated = ?, log = ? WHERE id = ?`
      )
      .run(finishedAt, status, outcome.itemsCreated, outcome.itemsUpdated, outcome.log, run.id);
  }
  await store().prepare('UPDATE scheduled_jobs SET last_run_at = ? WHERE kind = ?').run(finishedAt, kind);

  broadcast(currentOwnerId(), 'job:run', { kind, status, ...outcome, finishedAt });
  logger.info(`Job ${kind} ${status}`, { ...outcome });
  return { kind, status, ...outcome };
}

/**
 * Kinds whose work is per-owner: the cron must run them once PER owner, or under
 * multi-tenant they'd silently serve only owner #1. Everything else runs once —
 * review_day and fire_reminders iterate owners internally, snapshot_db is a single
 * DB-file copy, and prune_sync_events prunes globally by age.
 */
/** Jobs run as themselves — trusted system maintenance — so they carry every scope
 *  (incl. admin) inside their runWithOwner binding (W12). */
const JOB_SCOPES = [SCOPE_READ, SCOPE_WRITE, SCOPE_ADMIN];

// A new job kind also needs a decision in jobs/catch-up.ts: either it joins CATCH_UP_KINDS
// (run once after the server was down at its tick) or it gets a reason in NOT_CAUGHT_UP.
// The default for a kind nobody classified is "never caught up", and the test over the
// seeded kinds fails until someone chooses.
const OWNER_SCOPED_KINDS = new Set([
  'ingest_gmail',
  'ingest_gcal',
  'memory_suggest',
  'push_memory',
  'promote_possibles',
  'nightly_grooming',
  'auto_schedule',
  'generate_recurrences',
  'tag_tasks',
  'enrich_tasks',
  'sync_calendar',
  'advance_objectives',
  'calibrate_estimates',
  // Triality learning (§6b): weights are per-owner by construction — a shared
  // pass would pool one owner's feedback into another's ranking, which the design
  // rules out absolutely (no cross-owner learning, ever).
  'calibrate_triality',
  // Phase 8: the correction log is per-owner by construction — one owner's vocabulary
  // must never teach another's classifier.
  'calibrate_classification',
  // Placement-learning wave: placement_log is per-owner by construction — one owner's
  // corrections must never bias another owner's scheduler.
  'calibrate_placement',
  // Phase M §A0: plan-loop evidence is per-owner by construction, never pooled.
  'calibrate_plan_loop',
  // Close-loop wave, ticket 3: the dismissal evidence log is per-owner by
  // construction — never pool one owner's dismissals into another's rollup.
  'calibrate_dismissals',
  // Balance-targets wave, ticket 6: the weekly snapshot is per-owner evidence — never
  // pool one owner's targets/calendar into another's history.
  'snapshot_balance',
  'freeze_stars',
  'reset_routines',
]);

async function allOwnerIds(): Promise<string[]> {
  return (await store().prepare('SELECT id FROM owners').all<{ id: string }>()).map((o) => o.id);
}

/**
 * Run a job the way the scheduler does: once per owner for owner-scoped kinds (each
 * inside its own runWithOwner, so currentOwnerId() — and thus every owner-scoped
 * read/write, SSE broadcast and audit row — is that owner), once under the system
 * owner for global kinds. Owners are enumerated at run time so a freshly-provisioned
 * owner is picked up on the next tick. runJob never throws (it catches internally),
 * so one owner's failure doesn't stop the rest.
 *
 * The manual POST /api/jobs/:id/run path calls runJob directly under the requesting
 * owner's context — it does NOT fan out (a user "run now" is for their own account).
 */
/**
 * Kinds whose previous scheduled FAN-OUT hasn't returned yet (the cron-tick lock).
 *
 * A cron tick must never start a job kind that is still running. `ingest_gcal` over a
 * freshly-connected calendar takes far longer than its 30-minute period (it embeds every
 * pending possible through Ollama one at a time), so without this each tick piled a fresh
 * fan-out on top of the last — nine concurrent runs, each spawning its own MCP child, all
 * grinding the same rows.
 *
 * Kind-level, not per-owner, because the unit it protects is the whole per-owner fan-out
 * in `runScheduledJobInner`: a second tick must be refused outright, not allowed to race
 * ahead through the owners the first tick has already passed.
 *
 * In-process rather than a DB flag ON PURPOSE: the thing being guarded is "this server is
 * already doing it", and a row can outlive the process that wrote it. A DB lock would
 * need its own liveness story (see the restart sweep in boot) and could wedge the
 * scheduler permanently after an unclean exit.
 */
const tickInFlight = new Set<string>();

/**
 * True while a scheduled fan-out of this kind is running. The boot catch-up asks first, so
 * a kind whose real tick is already going is left alone quietly instead of being refused
 * by `runScheduledJob` with its "previous run is still going" warning.
 */
export function isScheduledJobBusy(kind: string): boolean {
  return tickInFlight.has(kind);
}

/**
 * `kind:owner` pairs with a run in progress — the lock on an INDIVIDUAL run, held by
 * `runJob` itself and therefore by every path that starts one.
 *
 * The tick lock above only ever covered the cron. Both manual triggers went straight to
 * `runJob` and were unguarded: `POST /api/jobs/run-now` is deliberately not admin-gated
 * (it runs the caller's own ingest), so any authenticated user could re-fire it at will
 * and stack exactly the concurrent fan-outs — each with its own MCP child — that the tick
 * lock exists to prevent. Guarding inside `runJob` closes every entrance at once.
 *
 * Keyed per owner rather than per kind because these kinds are owner-scoped work: one
 * owner's ingest running is no reason to refuse another's, and a kind-level lock here
 * would let a single busy tenant block every other tenant's manual sync.
 */
const runInFlight = new Set<string>();

/** The result a refused run reports: nothing ran, and the caller is told why. */
function skippedRun(kind: string, log: string): JobRunResult {
  return { kind, status: 'skipped', itemsCreated: 0, itemsUpdated: 0, log };
}

/**
 * The log `failInterruptedJobRuns` writes. A shared constant because jobs/catch-up.ts reads
 * it back: it counts these rows to stop a job that keeps killing the process from being
 * caught up on every boot. An inline literal in each place would let the two drift.
 */
export const INTERRUPTED_RUN_LOG = 'interrupted — server restarted';

/**
 * Mark job_runs left `running` by a previous process as errored.
 *
 * A run row is only ever finished by the process that created it, so any `running` row at
 * startup belongs to a process that is gone. Left alone they accumulate forever and make
 * the Jobs view claim work is in progress that nothing is doing. Called once at boot.
 *
 * The rows get `INTERRUPTED_RUN_LOG` as their log, and the boot catch-up counts them.
 */
export async function failInterruptedJobRuns(): Promise<number> {
  const { changes } = await store()
    .prepare(
      `UPDATE job_runs SET status = 'error', finished_at = ?, log = ?
        WHERE status = 'running'`,
    )
    .run(new Date().toISOString(), INTERRUPTED_RUN_LOG);
  if (changes > 0) logger.warn('Cleared interrupted job runs from a previous process', { count: changes });
  return changes;
}

export async function runScheduledJob(kind: string, opts: RunOpts = {}): Promise<void> {
  // Skip rather than queue: these are periodic refreshes, so the next tick is a better
  // answer than a backlog of identical runs racing each other.
  if (tickInFlight.has(kind)) {
    logger.warn(`Scheduled job ${kind} skipped — the previous run is still going`);
    return;
  }
  tickInFlight.add(kind);
  try {
    await runScheduledJobInner(kind, opts);
  } finally {
    tickInFlight.delete(kind);
  }
}

async function runScheduledJobInner(kind: string, opts: RunOpts): Promise<void> {
  if (OWNER_SCOPED_KINDS.has(kind)) {
    for (const ownerId of await allOwnerIds()) {
      try {
        await runWithOwner(ownerId, JOB_SCOPES, () => runJob(kind, opts));
      } catch (err) {
        logger.error(`Scheduled job ${kind} failed for owner ${ownerId}`, {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return;
  }

  try {
    await runWithOwner(SYSTEM_OWNER, JOB_SCOPES, () => runJob(kind, opts));
  } catch (err) {
    logger.error(`Scheduled job ${kind} failed`, {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * FTUE · T12 (#348) — the kinds a "Run my first sync now" click triggers: mirror
 * calendar events as locked meeting blocks first (`sync_calendar`), then mine
 * calendar/email for possibles (`ingest_gcal`/`ingest_gmail` — WP5: these only
 * extract + auto-promote, they place nothing themselves), then let grooming
 * (`nightly_grooming`) sweep and auto-block anything staged earlier in this same
 * pass. The exact ingest_gcal/ingest_gmail ordering doesn't matter — neither places
 * blocks on its own, and nightly_grooming's sweep at the end catches whatever either
 * one staged regardless of which ran first. All four are owner-scoped
 * (`OWNER_SCOPED_KINDS`), so calling `runJob` directly under the CURRENT owner's
 * context (already bound by `requireAuth`) is correct — this deliberately does NOT
 * fan out across owners like `runScheduledJob` does; see its own doc comment above
 * ("a user 'run now' is for their own account").
 */
export const RUN_NOW_KINDS = ['sync_calendar', 'ingest_gcal', 'ingest_gmail', 'nightly_grooming'] as const;

/** Owners with a run-now sequence in progress. */
const ingestNowInFlight = new Set<string>();

/**
 * Trigger the current owner's own ingest right now instead of waiting for the cron.
 * Sequential — `runJob` never throws, so one kind failing doesn't stop the rest.
 *
 * Locked for the whole SEQUENCE, not just per kind. `runJob`'s own guard would already
 * refuse a duplicate of the kind currently executing, but these four run one after
 * another: a second request arriving while the first is on `ingest_gcal` would find
 * `sync_calendar` free — the first having finished it — and redo it. The endpoint is
 * un-gated and a button drives it, so double-fires are the expected case, not the
 * exotic one.
 */
export async function runIngestNow(): Promise<JobRunResult[]> {
  const owner = currentOwnerId();
  if (ingestNowInFlight.has(owner)) {
    logger.warn('run-now skipped — an ingest sequence is already running for this owner', { owner });
    return RUN_NOW_KINDS.map((kind) => skippedRun(kind, 'skipped — a sync is already running'));
  }
  ingestNowInFlight.add(owner);
  try {
    const results: JobRunResult[] = [];
    for (const kind of RUN_NOW_KINDS) {
      results.push(await runJob(kind));
    }
    return results;
  } finally {
    ingestNowInFlight.delete(owner);
  }
}

export async function startCronJobs() {
  const jobs = await store()
    .prepare('SELECT id, kind, cron FROM scheduled_jobs WHERE enabled = 1')
    .all<{ id: string; kind: string; cron: string }>();

  for (const job of jobs) {
    new Cron(job.cron, () => runScheduledJob(job.kind));
    logger.info(
      `Cron registered: ${job.kind} [${job.cron}]${OWNER_SCOPED_KINDS.has(job.kind) ? ' (per-owner)' : ''}`
    );
  }
}
