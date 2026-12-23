// Pure data logic. No DOM, no storage, so it can be tested with `npm test`.

// One Sheet tab per table, one column per field. `id` must stay first.
export const TABLES = {
  people: ['id', 'name', 'order', 'updatedAt', 'deleted'],
  // Check-ins from before weeks ran Monday to Sunday. The id is the day it happened. Only read now:
  // newer weeks need no row, and are known by their Monday wherever a `weekId` is used.
  weeks: ['id', 'date', 'updatedAt', 'deleted'],
  // Longer goals: a month, a quarter, or any date range.
  goals: ['id', 'personId', 'title', 'doneWhen', 'start', 'end', 'status', 'updatedAt', 'deleted', 'order'],
  // Steps within a longer goal. The date can be blank.
  milestones: ['id', 'goalId', 'title', 'date', 'done', 'order', 'updatedAt', 'deleted'],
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

/** The Monday of the week a day falls in. */
export const weekOf = (iso) => addDays(iso, -((parse(iso).getUTCDay() + 6) % 7));
export function fmtWeek(iso) {
  const from = weekOf(iso), to = addDays(from, 6);
  return `${fmt(from)} – ${fmt(to, { ...(from.slice(0, 7) !== to.slice(0, 7) && { month: 'short' }), day: 'numeric' })}, ${to.slice(0, 4)}`;
}
export function weekName(iso, now = today()) {
  const away = daysBetween(weekOf(now), weekOf(iso));
  return { '-7': 'Last week', 0: 'This week', 7: 'Next week' }[away] || `Week of ${fmt(weekOf(iso))}`;
}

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
const isDate = (v) => /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(+parse(v)); // the Sheet can be edited by hand
/** The id for the week a day falls in: its Monday, unless an older check-in already covers that week. */
export function weekId(data, iso) {
  const monday = weekOf(iso);
  return live(data.weeks).find((w) => isDate(w.id) && weekOf(w.id) === monday)?.id ?? monday;
}
/** Ids of every week with something in it, plus this one, oldest first. */
export function weeks(data, now = today()) {
  const gone = new Set(data.weeks.filter((w) => w.deleted).map((w) => w.id));
  const used = [data.objectives, data.entries, data.progress].flatMap((rows) => live(rows).map((r) => r.weekId));
  const ids = [...live(data.weeks).map((w) => w.id), ...used].filter((id) => isDate(id) && !gone.has(id));
  return [...new Set([...ids, weekId(data, now)])].sort();
}
/** This week and the ones after it, to plan into. */
export const comingWeeks = (data, now = today(), count = 8) =>
  Array.from({ length: count }, (_, i) => weekId(data, addDays(now, i * 7)));
export const objectives = (data, weekId, personId) =>
  live(data.objectives).filter((o) => o.weekId === weekId && o.personId === personId).sort(byOrder);
/** The last week before this one that someone set goals in. Weeks can be skipped, by one person or everyone. */
export const lastWeekWithGoals = (data, week, personId) =>
  weeks(data).findLast((w) => w < week && objectives(data, w, personId).length);
export const milestones = (data, goalId) =>
  live(data.milestones).filter((s) => s.goalId === goalId)
    .sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || byOrder(a, b));
export const entry = (data, weekId, personId) =>
  data.entries.find((e) => e.id === `${weekId}|${personId}`) || {};

export const isOpen = (g) => (g.status || 'open') === 'open';
/** Someone's longer goals as they arranged them. Until then, soonest first. */
export const goalsOf = (data, personId) =>
  live(data.goals).filter((g) => g.personId === personId).sort((a, b) => byOrder(a, b) || (a.end < b.end ? -1 : 1));
/** Open goals to talk about at a check-in. From this week on, that includes goals that start later. */
export const activeGoals = (data, personId, week, now = today()) =>
  goalsOf(data, personId).filter((g) => isOpen(g) && (g.start <= addDays(weekOf(week), 6) || week >= weekOf(now)));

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
    else if (f === 'deleted' || f === 'done') out[f] = v === true || String(v).toUpperCase() === 'TRUE';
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
