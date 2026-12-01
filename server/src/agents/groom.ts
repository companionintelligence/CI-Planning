import { sqlite, vecAvailable } from '../db/index.js';
import { store } from '../db/store.js';
import { embed } from '../mcp/ollama.js';
import { logger } from '../lib/logger.js';
import { currentOwnerId } from '../lib/context.js';
import { promotePossible } from '../services/possibles.js';
import {
  excludeReviewedSql,
  onlyReviewedSql,
  reviewSourceKinds,
  reviewSourceKindsFor,
} from '../services/review-gate.js';
// The cosine SIMILARITY this file's dedupe decisions are made with — moved to lib so
// the classification exemplar index scores against the same one (NOT triality's
// squashed distance, which is a different function despite the similar name).
import { cosineSimilarity } from '../lib/vector.js';

export interface PromoteResult {
  promoted: number;
  /** Rows whose promote threw (e.g. a UNIQUE collision) — left pending for triage. */
  failed: number;
}

/**
 * Promote ALL pending possible_tasks into real tasks.
 *
 * AF-3: promotion is UNCONDITIONAL — no trust-mode gate, no confidence threshold. The
 * ingestion producers auto-promote at batch end (services/possibles.ts
 * `promoteAllPending`), so this function is the nightly SWEEPER for stragglers only
 * (rows created outside the producer paths, or left over from a mid-batch crash).
 * trust_mode now governs auto-BLOCKING only (resolveTrustPolicy → autoBlock).
 *
 * Each row goes through the ONE shared promotion core, `promotePossible`
 * (services/possibles.ts) — same column copy, same tag leveling (direction → level 1,
 * content → level 2), same audit row — so the sweeper can never drift from the manual
 * route / batch path again. Per-item poison isolation (no wrapping transaction): a row
 * whose promote throws (e.g. the 0027 partial UNIQUE(source_kind, source_ref) on tasks)
 * is logged and left pending; the rest of the sweep proceeds.
 *
 * AF-CU1 — OWNER-SCOPED: the nightly_grooming / promote_possibles jobs fan out once
 * per owner (jobs/index.ts OWNER_SCOPED_KINDS), so each run must sweep only `owner`'s
 * rows or the first fan-out iteration would process (and get job_runs credit for)
 * every owner's stragglers. NULL-owner legacy rows (hand-inserted before owner
 * scoping) are swept only when `opts.claimLegacy` is set: the job dispatcher
 * (jobs/index.ts, the layer allowed to know about the default-owner sentinel) sets it
 * solely for the DEFAULT owner's run, so legacy rows are claimed deterministically by
 * the fixed pre-multi-tenant owner they implicitly belonged to — previously whichever
 * owner's fan-out iteration ran first backfilled and grabbed them. The claiming run
 * backfills proposed_owner_id before promoting (the same fallback the old inline
 * INSERT applied at task-creation time). Single-tenant is byte-identical: the sole
 * owner IS the default owner, so the same rows (theirs + NULL) are processed.
 */
export async function promotePossibles(
  owner: string = currentOwnerId(),
  opts: { claimLegacy?: boolean } = {},
): Promise<PromoteResult> {
  // Review-gated sources are excluded HERE, not at the producer: this sweeper runs
  // unconditionally from nightly_grooming and promote_possibles, so a suggestion left
  // `pending` by its producer would otherwise be promoted at 02:00. The exclusion follows
  // this owner's trust mode, so Memory is swept only for a Hands-off owner.
  const kinds = await reviewSourceKindsFor(owner);
  const pending = await store()
    .prepare(
      `SELECT id, proposed_owner_id FROM possible_tasks
        WHERE status = 'pending' AND (proposed_owner_id = ?${opts.claimLegacy ? ' OR proposed_owner_id IS NULL' : ''})
          AND ${excludeReviewedSql(kinds)}`,
    )
    .all<{ id: string; proposed_owner_id: string | null }>(owner, ...kinds);

  let promoted = 0;
  let failed = 0;

  for (const p of pending) {
    // Legacy row (only ever selected under claimLegacy — see docstring): promotePossible
    // is owner-scoped (matches by proposed_owner_id), so backfill to this run's owner first.
    if (!p.proposed_owner_id) {
      await store().prepare(`UPDATE possible_tasks SET proposed_owner_id = ? WHERE id = ?`).run(owner, p.id);
    }
    try {
      // 'auto': the nightly straggler sweep promotes on the owner's behalf, so it is
      // not a decision and must not enter the dismissal-learning corpus (PromoteActor).
      const res = await promotePossible(owner, p.id, {}, { actor: 'auto' });
      if (res.ok) promoted++;
    } catch (err) {
      failed++;
      logger.error('promotePossibles: promote failed for possible — leaving pending', {
        owner,
        possibleId: p.id,
        err: (err as Error).message,
      });
    }
  }

  logger.info('promotePossibles done', { owner, promoted, failed });
  return { promoted, failed };
}


// Phase M C3: test override for the sqlite-vec path. null = use the real `vecAvailable`.
let vecOverride: boolean | null = null;
/** Test-only: force the vec0 KNN path (true), the cosine fallback (false), or auto (null). */
export function _setVecForTest(v: boolean | null): void { vecOverride = v; }

/**
 * Phase M C3 — the greedy dedupe via a transient `vec0` KNN index. Reproduces the
 * cosine loop's semantics EXACTLY: tasks are processed id-ASC, a task is a duplicate
 * iff it is ≥ threshold (by the SAME `cosineSimilarity()`) to an earlier *kept* task.
 * vec0 only accelerates "find the nearest kept vector"; the keep/drop decision still
 * uses `cosineSimilarity()`, so results are identical to the fallback. Throws on any vec
 * error (the caller then falls back to cosine); always drops its temp table.
 */
// DELIBERATELY still on the raw `sqlite` handle, and the only place left in this file
// that is. This path is sqlite-vec specific — a `vec0` virtual table and a `MATCH` KNN
// query — and Postgres has no counterpart short of pgvector. Handoff §6 deletes
// sqlite-vec at cutover, and the cosine fallback below already makes IDENTICAL keep/drop
// decisions, so the whole function is slated for deletion rather than translation.
// Routing it through the facade would be churn on dead code AND would imply it is
// backend-agnostic when it can only ever run on SQLite.
function dedupeIdsViaVec(vectors: { id: string; vec: number[] }[], threshold: number): { dupIds: string[]; compared: number } {
  const D = vectors[0].vec.length;
  sqlite.exec(`DROP TABLE IF EXISTS vec_dedupe_tmp`);
  sqlite.exec(`CREATE VIRTUAL TABLE vec_dedupe_tmp USING vec0(embedding float[${D}] distance_metric=cosine)`);
  try {
    const ins = sqlite.prepare(`INSERT INTO vec_dedupe_tmp(rowid, embedding) VALUES (?, ?)`);
    const knn = sqlite.prepare(`SELECT rowid FROM vec_dedupe_tmp WHERE embedding MATCH ? ORDER BY distance LIMIT 1`);
    const dupIds: string[] = [];
    let compared = 0;
    let kept = 0;
    for (let i = 0; i < vectors.length; i++) {
      const v = vectors[i];
      if (v.vec.length !== D) throw new Error('embedding dimension mismatch'); // bail → cosine fallback
      const f = new Float32Array(v.vec);
      if (kept > 0) {
        const near = knn.get(f) as { rowid: number | bigint } | undefined;
        if (near) {
          compared++;
          const otherIdx = Number(near.rowid); // rowid is the kept vector's index
          if (cosineSimilarity(v.vec, vectors[otherIdx].vec) >= threshold) { dupIds.push(v.id); continue; }
        }
      }
      ins.run(BigInt(i), f); // keep: rowid = this vector's index
      kept++;
    }
    return { dupIds, compared };
  } finally {
    sqlite.exec(`DROP TABLE IF EXISTS vec_dedupe_tmp`);
  }
}

export interface DedupeResult {
  compared: number;
  duplicates: number;
  available: boolean;
}

/**
 * Mark near-duplicate pending possibles using embeddings (best-effort).
 * If Ollama embeddings are unavailable, returns { available: false } without throwing.
 *
 * AF-3: `opts.owner` scopes the pass to one owner's pending rows (by
 * `proposed_owner_id`, the table's owner key) — the inline post-ingest dedupe uses it
 * so one owner's batch never compares against (or marks) another owner's rows.
 * AF-CU1: the nightly grooming call is owner-scoped too (the job fans out per owner);
 * omitting `opts.owner` keeps the historical whole-table sweep for ad-hoc use.
 *
 * `opts.scope` partitions the pool by review gate, and is REQUIRED once email
 * suggestions linger as `pending`. The partition follows the owner's trust mode (Memory
 * is reviewed unless Hands-off). Without `opts.owner` the Balanced partition is used,
 * the conservative choice. An unpartitioned pass compares a fresh gcal/text
 * possible against a lingering email one and — because rows are ordered `id ASC` and
 * uuid7 is time-ordered — marks the NEWER, non-email row `duplicate`. That would be a
 * silent regression for a producer this feature never meant to touch. Omitting `scope`
 * keeps the historical whole-pool behaviour for ad-hoc callers.
 */
export async function dedupePossibles(
  opts: {
    threshold?: number;
    embedFn?: (text: string) => Promise<number[]>;
    owner?: string;
    scope?: 'auto' | 'review';
  } = {},
): Promise<DedupeResult> {
  const threshold = opts.threshold ?? 0.92;
  const embedFn = opts.embedFn ?? embed; // injectable for tests (avoids cross-file module mocks)
  const kinds = opts.scope ? (opts.owner ? await reviewSourceKindsFor(opts.owner) : reviewSourceKinds()) : [];
  const scopeSql =
    opts.scope === 'auto' ? ` AND ${excludeReviewedSql(kinds)}` : opts.scope === 'review' ? ` AND ${onlyReviewedSql(kinds)}` : '';
  const scopeParams = kinds;
  const pending = await (
    opts.owner
      ? store()
          .prepare(
            `SELECT id, raw_title FROM possible_tasks WHERE status = 'pending' AND proposed_owner_id = ?${scopeSql} ORDER BY id ASC`,
          )
          .all<{ id: string; raw_title: string }>(opts.owner, ...scopeParams)
      : store()
          .prepare(`SELECT id, raw_title FROM possible_tasks WHERE status = 'pending'${scopeSql} ORDER BY id ASC`)
          .all<{ id: string; raw_title: string }>(...scopeParams)
  );

  if (pending.length < 2) return { compared: 0, duplicates: 0, available: true };

  let vectors: { id: string; vec: number[] }[];
  try {
    vectors = [];
    for (const p of pending) vectors.push({ id: p.id, vec: await embedFn(p.raw_title) });
  } catch (err) {
    logger.warn('dedupePossibles: embeddings unavailable, skipping', { err: (err as Error).message });
    return { compared: 0, duplicates: 0, available: false };
  }

  const markDup = store().prepare("UPDATE possible_tasks SET status = 'duplicate' WHERE id = ?");

  // C3: fast path — vec0 KNN when the extension is loaded. Identical decisions to the
  // cosine loop (the keep/drop still uses cosineSimilarity()); any vec error falls
  // through below.
  if ((vecOverride ?? vecAvailable) && vectors.length >= 2) {
    try {
      const { dupIds, compared } = dedupeIdsViaVec(vectors, threshold);
      for (const id of dupIds) await markDup.run(id);
      logger.info('dedupePossibles done (vec0 KNN)', { compared, duplicates: dupIds.length });
      return { compared, duplicates: dupIds.length, available: true };
    } catch (err) {
      logger.warn('dedupePossibles: vec0 path failed, using cosine fallback', { err: (err as Error).message });
      // fall through to the deterministic cosine loop
    }
  }

  let duplicates = 0;
  let compared = 0;
  const kept: string[] = [];
  for (const v of vectors) {
    let isDup = false;
    for (const k of kept) {
      compared++;
      const other = vectors.find((x) => x.id === k)!;
      if (cosineSimilarity(v.vec, other.vec) >= threshold) {
        await markDup.run(v.id);
        duplicates++;
        isDup = true;
        break;
      }
    }
    if (!isDup) kept.push(v.id);
  }

  logger.info('dedupePossibles done', { compared, duplicates });
  return { compared, duplicates, available: true };
}

/** Bump priority of `owner`'s overdue open tasks so they surface. Returns count updated.
 *  AF-CU1: owner-scoped — nightly_grooming fans out per owner, so an unscoped UPDATE
 *  would let the first owner's run bump (and count) every owner's tasks. */
export async function surfaceOverdue(owner: string = currentOwnerId(), asOf = new Date().toISOString()): Promise<number> {
  const res = await store()
    .prepare(
      `UPDATE tasks SET priority = MAX(1, priority - 1)
       WHERE owner_id = ? AND status = 'open' AND due_at IS NOT NULL AND due_at < ? AND priority > 1`
    )
    .run(owner, asOf);
  return res.changes;
}
