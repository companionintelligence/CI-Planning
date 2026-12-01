import { describe, it, expect, beforeEach } from 'vitest';
import { sqlite } from '../src/db/index.js';
import { SYSTEM_OWNER, ALL_SCOPES, runWithOwner } from '../src/lib/context.js';
import { newId } from '../src/lib/ids.js';
import { requiresReview, reviewSourceKinds, trustModeFor } from '../src/services/review-gate.js';
import { promoteAllPending } from '../src/services/possibles.js';
import { promotePossibles } from '../src/agents/groom.js';
import { resetDb } from './helpers.js';

/**
 * Companion Memory suggestions follow the owner's trust mode. Balanced and Cautious keep
 * them in the inbox. Hands-off (the top bar's "Auto") promotes them, and the auto-schedule
 * places them. Email waits in every mode.
 */

function seedPossible(title: string, sourceKind: string, ref = title): string {
  const row = sqlite
    .prepare(
      `INSERT INTO possible_tasks (id, raw_title, source_kind, source_ref, confidence, status, proposed_owner_id)
       VALUES (uuid7(), ?, ?, ?, 0.9, 'pending', ?) RETURNING id`,
    )
    .get(title, sourceKind, ref, SYSTEM_OWNER) as { id: string };
  return row.id;
}

function setTrust(mode: string): void {
  const updated = sqlite
    .prepare(`UPDATE scheduling_prefs SET trust_mode = ? WHERE owner_id = ?`)
    .run(mode, SYSTEM_OWNER);
  if (updated.changes === 0) {
    sqlite
      .prepare(`INSERT INTO scheduling_prefs (id, owner_id, trust_mode) VALUES (?, ?, ?)`)
      .run(newId(), SYSTEM_OWNER, mode);
  }
}

const statusOf = (id: string) =>
  (sqlite.prepare(`SELECT status FROM possible_tasks WHERE id = ?`).get(id) as { status: string }).status;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithOwner(SYSTEM_OWNER, ALL_SCOPES, fn);

beforeEach(() => resetDb());

describe('review gate by trust mode (pure)', () => {
  it('email is reviewed in every mode', () => {
    for (const mode of ['cautious', 'balanced', 'hands_off']) {
      expect(requiresReview('gmail', mode)).toBe(true);
    }
  });

  it('memory is reviewed in Cautious and Balanced, and not in Hands-off', () => {
    expect(requiresReview('memory', 'cautious')).toBe(true);
    expect(requiresReview('memory', 'balanced')).toBe(true);
    expect(requiresReview('memory', 'hands_off')).toBe(false);
  });

  it('defaults to Balanced when the mode is unknown, so Memory stays reviewed', () => {
    expect(requiresReview('memory')).toBe(true);
    expect(requiresReview('memory', null)).toBe(true);
    expect(reviewSourceKinds('something-else')).toEqual(['gmail', 'memory']);
  });

  it('never gates unrelated sources or legacy NULL rows', () => {
    expect(requiresReview('gcal', 'balanced')).toBe(false);
    expect(requiresReview(null, 'balanced')).toBe(false);
  });
});

describe('trust mode per owner', () => {
  it('reads Hands-off and Cautious, and treats a missing row as Balanced', async () => {
    expect(await run(() => trustModeFor(SYSTEM_OWNER))).toBe('balanced');
    setTrust('hands_off');
    expect(await run(() => trustModeFor(SYSTEM_OWNER))).toBe('hands_off');
    setTrust('cautious');
    expect(await run(() => trustModeFor(SYSTEM_OWNER))).toBe('cautious');
  });
});

describe('promotion follows the trust mode', () => {
  it('Balanced: Memory stays pending for the inbox, while calendar items promote', async () => {
    const memory = seedPossible('Attend the planning review', 'memory');
    const cal = seedPossible('Prep the review', 'gcal');
    await run(() => promoteAllPending(SYSTEM_OWNER));
    expect(statusOf(memory)).toBe('pending');
    expect(statusOf(cal)).toBe('promoted');
  });

  it('Hands-off (Auto): Memory promotes, while email still waits', async () => {
    setTrust('hands_off');
    const mail = seedPossible('Reply to the vendor', 'gmail');
    const memory = seedPossible('Attend the planning review', 'memory');
    await run(() => promoteAllPending(SYSTEM_OWNER));
    expect(statusOf(memory)).toBe('promoted');
    expect(statusOf(mail)).toBe('pending');
  });

  it('the 02:00 sweeper also promotes Memory only for a Hands-off owner', async () => {
    const memory = seedPossible('Attend the planning review', 'memory');
    await run(() => promotePossibles(SYSTEM_OWNER, { claimLegacy: true }));
    expect(statusOf(memory)).toBe('pending');

    setTrust('hands_off');
    const mail = seedPossible('Reply to the vendor', 'gmail');
    await run(() => promotePossibles(SYSTEM_OWNER, { claimLegacy: true }));
    expect(statusOf(memory)).toBe('promoted');
    expect(statusOf(mail)).toBe('pending');
  });
});
