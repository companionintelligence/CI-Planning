import { store } from '../db/store.js';

/**
 * Which `possible_tasks` sources wait for the owner before they become tasks.
 *
 * Email can mention someone else's commitment, so it always waits. Companion Memory
 * events wait in Cautious and Balanced, where the owner keeps a say over what lands in
 * their task list. In Hands-off (the top bar's "Auto") the owner has chosen to let them
 * through, so Memory suggestions auto-promote and auto-schedule like every other producer.
 *
 * This module is the ONE place that decision lives. It is applied at the auto-promote
 * DECISION points (`promoteAllPending`, `promotePossibles`, `dedupePossibles`) and at the
 * inbox read, not at the producers. Gating the producer would not work: `promotePossibles`
 * is an unconditional sweeper run by `nightly_grooming`, so anything left pending at
 * ingest would be promoted at 02:00 regardless.
 *
 * The gate is per owner: it reads that owner's `scheduling_prefs.trust_mode`. An owner
 * with no row, or an unknown value, is Balanced, which is the engine's default too.
 */
export type ReviewTrustMode = 'cautious' | 'balanced' | 'hands_off';

/** Source kinds that wait for the owner in every trust mode. */
export const ALWAYS_REVIEW_SOURCE_KINDS = ['gmail'] as const;

/** Source kinds that wait for the owner unless the owner is in Hands-off. */
export const REVIEW_UNLESS_HANDS_OFF_SOURCE_KINDS = ['memory'] as const;

/** Every source kind reviewed under Cautious and Balanced (the default). */
export const REVIEW_SOURCE_KINDS = [
  ...ALWAYS_REVIEW_SOURCE_KINDS,
  ...REVIEW_UNLESS_HANDS_OFF_SOURCE_KINDS,
] as const;

export type ReviewSourceKind = (typeof REVIEW_SOURCE_KINDS)[number];

/** The review-gated source kinds for a trust mode. Anything other than 'hands_off' is reviewed. */
export function reviewSourceKinds(trustMode?: string | null): readonly string[] {
  return trustMode === 'hands_off' ? ALWAYS_REVIEW_SOURCE_KINDS : REVIEW_SOURCE_KINDS;
}

/**
 * True when a possible of this source must wait for the owner in this trust mode.
 *
 * A null/undefined `source_kind` is NOT review-gated: the column is nullable and legacy
 * rows carry NULL, which the `claimLegacy` sweep depends on continuing to promote.
 * `trustMode` defaults to Balanced so callers that do not know the owner stay conservative.
 */
export function requiresReview(sourceKind: string | null | undefined, trustMode?: string | null): boolean {
  return sourceKind != null && reviewSourceKinds(trustMode).includes(sourceKind);
}

/** One owner's trust mode, read the way the engine reads it. Unknown or missing is Balanced. */
export async function trustModeFor(owner: string): Promise<ReviewTrustMode> {
  const row = await store()
    .prepare(`SELECT trust_mode FROM scheduling_prefs WHERE owner_id = ?`)
    .get<{ trust_mode: string }>(owner);
  if (row?.trust_mode === 'hands_off') return 'hands_off';
  if (row?.trust_mode === 'cautious') return 'cautious';
  return 'balanced';
}

/** The review-gated source kinds for one owner, resolved from that owner's trust mode. */
export async function reviewSourceKindsFor(owner: string): Promise<readonly string[]> {
  return reviewSourceKinds(await trustModeFor(owner));
}

/**
 * SQL fragment excluding the given review-gated kinds, for the auto-promote/dedupe selects.
 * Bind one parameter per kind, in order.
 *
 * NULL-SAFE BY CONSTRUCTION: `NULL NOT IN (…)` evaluates to NULL, not true, so a bare
 * `NOT IN` would silently drop every legacy NULL-source row from the sweeper. The
 * explicit `IS NULL` arm is what keeps those rows being promoted.
 */
export function excludeReviewedSql(kinds: readonly string[]): string {
  return `(source_kind IS NULL OR source_kind NOT IN (${kinds.map(() => '?').join(',')}))`;
}

/** SQL fragment selecting ONLY the given review-gated kinds. NULL source is not review-gated. */
export function onlyReviewedSql(kinds: readonly string[]): string {
  return `(source_kind IN (${kinds.map(() => '?').join(',')}))`;
}
