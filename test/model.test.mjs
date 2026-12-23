import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/model.js';
import { importDoc } from '../tools/import-doc.mjs';

test('period presets cross the year end', () => {
  assert.deepEqual(m.periodPresets('2026-12-22'), [
    { label: 'December', start: '2026-12-01', end: '2026-12-31' },
    { label: 'January', start: '2027-01-01', end: '2027-01-31' },
    { label: 'Q4 2026', start: '2026-10-01', end: '2026-12-31' },
    { label: 'Q1 2027', start: '2027-01-01', end: '2027-03-31' },
  ]);
});

test('a new goal runs to the end of the month, or the next one if that is close', () => {
  assert.deepEqual(m.defaultPeriod('2026-12-02'), { start: '2026-12-02', end: '2026-12-31' });
  assert.deepEqual(m.defaultPeriod('2026-12-22'), { start: '2026-12-22', end: '2027-01-31' });
});

test('scores: blank is not the same as not done', () => {
  assert.equal(m.scoreName(''), 'Not scored');
  assert.equal(m.scoreName(0), 'Not done');
  assert.equal(m.scoreName(0.25), 'Partly');
  assert.equal(m.scoreName(1), 'Done');
  assert.equal(m.cleanRow('objectives', { id: 'a', score: '' }).score, '');
  assert.equal(m.cleanRow('objectives', { id: 'a', score: 0 }).score, 0);
});

test('imports the old doc format', () => {
  const { data, skipped } = importDoc([
    '## **Friday Jan 8, 2027**', '### *Sam*', '**Motto****:** “*Onward\\!*”', '**Goals:**',
    '  - Call home', '  - Write', '      - One page', '**Notes:**', '  - Good week', '      - Slept',
    '## **Wednesday Dec 30, 2026**', '### *Sam*', '**Motto: **“”', '**Goals**:', '  - ~~Pack~~', '  - ',
    '## **Tuesday June 23, 2026**', '### *Sam*', 'Something older',
    '# Template', '## **Wednesday Nov 18, 2026**',
  ].join('\n'));
  assert.deepEqual(data.weeks.map((w) => w.id), ['2027-01-08', '2026-12-30']);
  assert.deepEqual(data.objectives.map((o) => [o.text, o.score]), [['Call home', ''], ['Write\n- One page', ''], ['Pack', 1]]);
  assert.equal(data.entries[0].motto, 'Onward!');
  assert.equal(data.entries[0].lookingBack, '- Good week\n    - Slept');
  assert.equal(data.entries[1].motto, '');
  assert.deepEqual(skipped, ['2026-06-23']);
});
