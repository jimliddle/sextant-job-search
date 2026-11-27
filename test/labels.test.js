import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNewSince, daysAgo, foundLabel, lastSeenLabel } from '../app/js/labels.js';

const run1 = '2026-11-25T06:41:00.000Z';
const run2 = '2026-11-27T06:41:00.000Z';

test('new means found after the last search the user saw', () => {
  const a = { active: true, firstSeen: run1 };
  const b = { active: true, firstSeen: run2 };
  assert.equal(isNewSince(a, null), true, 'everything is new before anything has been seen');
  assert.equal(isNewSince(a, run1), false);
  assert.equal(isNewSince(b, run1), true);
  assert.equal(isNewSince(b, run2), false);
  assert.equal(isNewSince({ active: false, firstSeen: run2 }, run1), false, 'closed jobs are never new');
  assert.equal(isNewSince({ active: true }, null), false);
});

test('day wording', () => {
  const now = new Date(2026, 10, 27, 15, 0);
  assert.equal(daysAgo(new Date(2026, 10, 27, 1, 0).toISOString(), now), 'today');
  assert.equal(daysAgo(new Date(2026, 10, 26, 23, 0).toISOString(), now), 'yesterday');
  assert.equal(daysAgo(new Date(2026, 10, 22).toISOString(), now), '5 days ago');
  assert.equal(daysAgo(new Date(2026, 10, 6).toISOString(), now), '3 weeks ago');
  assert.equal(daysAgo(new Date(2026, 6, 1).toISOString(), now), '4 months ago');
  assert.equal(daysAgo('garbage', now), '');
  assert.equal(foundLabel({ firstSeen: new Date(2026, 10, 24).toISOString() }, now), 'Found 3 days ago');
  assert.equal(lastSeenLabel({ lastSeen: new Date(2026, 10, 26).toISOString() }, now), 'Last seen yesterday');
});
