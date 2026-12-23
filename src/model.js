// Pure data logic. No DOM, no storage, so it can be tested with `npm test`.

// One Sheet tab per table, one column per field. `id` must stay first.
export const TABLES = {
  people: ['id', 'name', 'order', 'updatedAt', 'deleted'],
  // A check-in meeting. The id is its date.
  weeks: ['id', 'date', 'updatedAt', 'deleted'],
  // Longer goals: a month, a quarter, or any date range.
  goals: ['id', 'personId', 'title', 'doneWhen', 'start', 'end', 'status', 'updatedAt', 'deleted'],
  // Week-sized goals. Set at check-in `weekId`, scored at the following one.
  // score is 0 to 1 (blank = not scored yet), so finer steps can be added later.
  objectives: ['id', 'weekId', 'personId', 'goalId', 'text', 'score', 'note', 'carriedFrom', 'order', 'updatedAt', 'deleted'],
  // One per person per check-in. id = week|person
  entries: ['id', 'weekId', 'personId', 'motto', 'lookingBack', 'comingUp', 'updatedAt', 'deleted'],
  // How far along a longer goal was at a given check-in. id = week|goal
  progress: ['id', 'weekId', 'goalId', 'percent', 'note', 'updatedAt', 'deleted'],
};

export const emptyData = () => Object.fromEntries(Object.keys(TABLES).map((t) => [t, []]));
export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const isBlank = (v) => v === undefined || v === null || v === '';

// ---- dates (plain YYYY-MM-DD strings, handled in UTC so they never shift) ----
const DAY = 86400000;
const parse = (iso) => new Date(iso + 'T00:00:00Z');
export const toIso = (d) => d.toISOString().slice(0, 10);
export const today = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
export const addDays = (iso, n) => toIso(new Date(+parse(iso) + n * DAY));
export const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / DAY);
export const fmt = (iso, opts = { month: 'short', day: 'numeric' }) =>
  parse(iso).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });

export function periodPresets(iso) {
  const d = parse(iso);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), q = Math.floor(m / 3);
  const span = (from, months) => ({
    start: toIso(new Date(Date.UTC(y, from, 1))),
    end: toIso(new Date(Date.UTC(y, from + months, 0))),
  });
  const month = (from) => ({ label: new Date(Date.UTC(y, from, 1)).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }), ...span(from, 1) });
  const quarter = (n) => {
    const s = span(n * 3, 3);
    return { label: `Q${(n % 4) + 1} ${s.start.slice(0, 4)}`, ...s };
  };
  return [month(m), month(m + 1), quarter(q), quarter(q + 1)];
}

/** What a newly typed goal gets: through the end of this month, or next month if this one is nearly over. */
export function defaultPeriod(iso) {
  const [thisMonth, nextMonth] = periodPresets(iso);
  return { start: iso, end: daysBetween(iso, thisMonth.end) >= 14 ? thisMonth.end : nextMonth.end };
}

// ---- queries ----
const live = (rows) => rows.filter((r) => !r.deleted);
const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0);

export const people = (data) => live(data.people).sort(byOrder);
export const weeks = (data) => live(data.weeks).sort((a, b) => (a.date < b.date ? -1 : 1));
export function neighbors(data, weekId) {
  const all = weeks(data);
  const i = all.findIndex((w) => w.id === weekId);
  return { prev: all[i - 1], next: all[i + 1] };
}
export const objectives = (data, weekId, personId) =>
  live(data.objectives).filter((o) => o.weekId === weekId && o.personId === personId).sort(byOrder);
export const entry = (data, weekId, personId) =>
  data.entries.find((e) => e.id === `${weekId}|${personId}`) || {};

/** Open goals to talk about at a check-in. The newest check-in also lists goals that start later. */
export const activeGoals = (data, personId, date) => {
  const newest = weeks(data).at(-1)?.date;
  return live(data.goals)
    .filter((g) => g.personId === personId && (g.status || 'open') === 'open' && (g.start <= date || date === newest))
    .sort((a, b) => (a.end < b.end ? -1 : 1));
};

/** Most recent recorded progress on or before `date`. */
export function progressAsOf(data, goalId, date) {
  return live(data.progress)
    .filter((p) => p.goalId === goalId && p.weekId <= date && !isBlank(p.percent))
    .sort((a, b) => (a.weekId < b.weekId ? 1 : -1))[0];
}

export const scoreName = (score) =>
  isBlank(score) ? 'Not scored' : Number(score) >= 1 ? 'Done' : Number(score) > 0 ? 'Partly' : 'Not done';

/** Turn whatever a Sheet or JSON file holds into the types the app expects. */
export function cleanRow(table, row) {
  const out = {};
  for (const f of TABLES[table]) {
    const v = row[f];
    if (f === 'score' || f === 'percent' || f === 'order') out[f] = isBlank(v) || Number.isNaN(Number(v)) ? '' : Number(v);
    else if (f === 'deleted') out[f] = v === true || String(v).toUpperCase() === 'TRUE';
    else out[f] = isBlank(v) ? '' : String(v);
  }
  return out;
}

/** Combine rows sharing an id (two people created the same one at once). Later non-blank values win. */
export function dedupe(rows) {
  const map = new Map();
  for (const r of rows) {
    const old = map.get(r.id);
    if (!old) map.set(r.id, { ...r });
    else for (const [k, v] of Object.entries(r)) if (!isBlank(v)) old[k] = v;
  }
  return [...map.values()];
}
