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

test('a week is Monday to Sunday, and any day in it is the same check-in', () => {
  const data = m.emptyData();
  assert.equal(m.weekOf('2026-12-21'), '2026-12-21');
  assert.equal(m.weekOf('2026-12-27'), '2026-12-21');
  assert.equal(m.weekId(data, '2026-12-23'), m.weekId(data, '2026-12-27'));
  assert.equal(m.fmtWeek('2026-12-23'), 'Dec 21 – 27, 2026');
  assert.equal(m.fmtWeek('2026-12-30'), 'Dec 28 – Jan 3, 2027');
});

test('older check-ins keep their own date as the id for their week', () => {
  const data = { ...m.emptyData(), weeks: [{ id: '2026-12-18', date: '2026-12-18' }, { id: 'oops' }] };
  assert.equal(m.weekId(data, '2026-12-14'), '2026-12-18');
  assert.deepEqual(m.weeks(data, '2026-12-23'), ['2026-12-18', '2026-12-21']);
  assert.deepEqual(m.comingWeeks(data, '2026-12-16', 3), ['2026-12-18', '2026-12-21', '2026-12-28']);
});

test('goals from before a skipped week still come up to be scored', () => {
  const goal = (id, weekId, personId) => ({ id, weekId, personId, text: id });
  const data = { ...m.emptyData(), objectives: [goal('a', '2026-12-07', 'sam'), goal('b', '2026-12-14', 'kit'), { ...goal('c', '2026-12-14', 'sam'), deleted: true }] };
  assert.equal(m.lastWeekWithGoals(data, '2026-12-21', 'sam'), '2026-12-07');
  assert.equal(m.lastWeekWithGoals(data, '2026-12-21', 'kit'), '2026-12-14');
  assert.equal(m.lastWeekWithGoals(data, '2026-12-07', 'sam'), undefined);
});

test('longer goals follow the chosen order, milestones their dates', () => {
  const data = { ...m.emptyData(),
    goals: [{ id: 'late', personId: 'p', end: '2027-03-01', order: 1, start: '2027-02-01' }, { id: 'soon', personId: 'p', end: '2027-01-01', order: 2, start: '2026-12-01' }],
    milestones: [{ id: 'any', goalId: 'g', date: '', order: 1 }, { id: 'two', goalId: 'g', date: '2027-02-01', order: 2 }, { id: 'one', goalId: 'g', date: '2027-01-01', order: 3 }] };
  assert.deepEqual(m.goalsOf(data, 'p').map((g) => g.id), ['late', 'soon']);
  assert.deepEqual(m.activeGoals(data, 'p', '2026-12-14', '2026-12-23').map((g) => g.id), ['soon']);
  assert.deepEqual(m.activeGoals(data, 'p', '2026-12-21', '2026-12-23').map((g) => g.id), ['late', 'soon']);
  assert.deepEqual(m.milestones(data, 'g').map((s) => s.id), ['one', 'two', 'any']);
  assert.equal(m.cleanRow('milestones', { id: 'a', done: 'TRUE' }).done, true);
});

const outline = (...lines) => lines.map((l, i) => ({ id: l.trim()[0], text: l.trim(), indent: (l.length - l.trimStart().length) / 2, goalId: '', order: i + 1, weekId: 'w', personId: 'p' }));
const draw = (list) => list.map((o) => '  '.repeat(m.depth(o)) + o.text);

test('nesting and un-nesting take the lines underneath along', () => {
  const list = outline('a', 'b', '  c', 'd');
  assert.deepEqual(draw(m.nest(list, 'b', 'a')), ['a', '  b', '    c', 'd']);
  assert.deepEqual(draw(m.unnest(m.nest(list, 'b', 'a'), 'b')), draw(list));
  // The goals page shows only a and d, so d goes under a, not under b.
  assert.deepEqual(draw(m.nest(list, 'd', 'a')), ['a', '  d', 'b', '  c']);
});

test('only outermost goals hold the link to a longer goal', () => {
  const list = outline('a', '  b', 'c').map((o) => ({ ...o, goalId: { a: 'g', c: 'h' }[o.id] || '' }));
  assert.deepEqual(m.linkedTo(list, 'g').map((o) => o.id), ['a', 'b']);
  assert.equal(m.nest(list, 'c', 'b')[2].goalId, '');
  assert.equal(m.unnest(list, 'b')[1].goalId, 'g');
});

test('joining a line to the one above keeps its text and what was under it', () => {
  assert.deepEqual(draw(m.joinUp(outline('a', 'b', '  c'), 'b', 'a')), ['ab', '  c']);
  const blank = outline('a', 'b');
  blank[0].text = '';
  assert.deepEqual(m.joinUp(blank, 'b', 'a').map((o) => o.id), ['b']);
});

test('saves only what changed in a list', () => {
  const list = outline('a', 'b', 'c');
  assert.deepEqual(m.listChanges(list, list), []);
  assert.deepEqual(m.listChanges(list, m.joinUp(list, 'c', 'b')), [['c', { deleted: true }], ['b', { text: 'bc' }]]);
  assert.deepEqual(m.listChanges(list, m.insertAfter(list, 'a', { id: 'n', text: '' })),
    [['n', { text: '', order: 2 }], ['b', { order: 3 }], ['c', { order: 4 }]]);
});

test('a sub-goal whose parent is gone moves out to fit', () => {
  const objectives = outline('a', '  b', '    c');
  objectives[0].deleted = true;
  assert.deepEqual(draw(m.objectives({ ...m.emptyData(), objectives }, 'w', 'p')), ['b', '  c']);
});

test('progress counts milestones, or weekly goals when there are none', () => {
  const step = (id, doneOn) => ({ id, goalId: 'g', title: id, done: Boolean(doneOn), doneOn: doneOn || '' });
  const weekly = { objectives: [{ id: 'o', goalId: 'g', weekId: '2026-12-07', score: 1 }, { id: 'p', goalId: 'g', weekId: '2026-12-07', score: 0.5 }, { id: 'q', goalId: 'g', weekId: '2026-12-14', score: 1 }] };
  const data = { ...m.emptyData(), ...weekly, milestones: [step('a', '2026-12-09'), step('b', '2026-12-23'), step('c')] };
  assert.deepEqual(m.progress(data, 'g'), { done: 2, total: 3 });
  assert.deepEqual(m.progress(data, 'g', '2026-12-14'), { done: 1, total: 3 });
  assert.deepEqual(m.progress({ ...data, milestones: [] }, 'g'), { done: 2 });
  assert.deepEqual(m.progress({ ...data, milestones: [] }, 'g', '2026-12-14'), { done: 1 });
});

test('a check-in lists the milestones ticked that week, and what is left from this week on', () => {
  const step = (id, doneOn) => ({ id, goalId: 'g', title: id, date: '', done: doneOn !== undefined, doneOn: doneOn || '' });
  const data = { ...m.emptyData(), milestones: [step('old', '2026-12-09'), step('now', '2026-12-23'), step('left'), step('undated', '')] };
  const at = (week) => m.milestonesAt(data, 'g', week, '2026-12-23').map((s) => s.id);
  assert.deepEqual(at('2026-12-07'), ['old']);
  assert.deepEqual(at('2026-12-21'), ['now', 'left']);
  assert.deepEqual(at('2026-12-28'), ['left']);
});
