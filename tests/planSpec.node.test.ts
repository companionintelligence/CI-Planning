// spec/plans/index.md, "Elapsed minutes clamp at zero and measure UTC delta"

import assert from 'node:assert/strict';
import test from 'node:test';
import { elapsedMinutes } from '../server/src/lib/duration.ts';

test('elapsedMinutes measures exact UTC minutes across DST and clamps reversed instants at 0', () => {
  // Spring-forward UTC window stays exact 60 minutes.
  assert.equal(elapsedMinutes('2026-03-08T09:00:00Z', '2026-03-08T10:00:00Z'), 60);
  // Reversed pair clamps at 0 instead of returning negative minutes.
  assert.equal(elapsedMinutes('2026-03-08T10:30:00Z', '2026-03-08T10:00:00Z'), 0);
  // Malformed or empty timestamps return 0 instead of NaN.
  assert.equal(elapsedMinutes('not-a-date', '2026-03-08T10:00:00Z'), 0);
  assert.equal(elapsedMinutes('2026-03-08T09:00:00Z', 'not-a-date'), 0);
  assert.equal(elapsedMinutes('', '2026-03-08T10:00:00Z'), 0);
  assert.equal(elapsedMinutes('2026-03-08T09:00:00Z', ''), 0);
  assert.equal(elapsedMinutes('', ''), 0);
});
