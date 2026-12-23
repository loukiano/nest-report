import { html, render, useState, useEffect, useRef, useLayoutEffect } from '../vendor/preact-htm.js';
import * as m from './model.js';
import { createStore } from './store.js';
import { localBackend } from './local.js';
import { googleAuth, sheetsBackend } from './sheets.js';
import { liveConnection } from './live.js';
import * as config from '../config.js';

const { GOOGLE_CLIENT_ID, SHEET_ID, RELAY_URL } = config;

const sample = new URLSearchParams(location.search).has('sample');
const shared = !sample && GOOGLE_CLIENT_ID && SHEET_ID;
const LOCAL_KEY = 'house-status'; // the project's old name, kept so saved check-ins still load
const auth = shared && googleAuth(GOOGLE_CLIENT_ID);
const backend = shared
  ? sheetsBackend({ sheetId: SHEET_ID, auth, live: RELAY_URL ? liveConnection({ url: RELAY_URL, token: auth.token }) : null })
  : localBackend(sample
    ? { key: 'nest-report-sample', seedUrls: ['data/sample.json'] }
    : { key: LOCAL_KEY, seedUrls: ['data/local.json'] });
const store = createStore(backend);
addEventListener('beforeunload', (e) => { if (backend.unsaved) e.preventDefault(); });


// ---- routing: #/<week>/<person> for a check-in ("now" is always this week), #/goals/<person> ----
const readRoute = () => location.hash.replace(/^#\/?/, '');
const go = (...to) => { location.hash = `#/${to.join('/')}`; };

// ---- small pieces ----

const SAVE_MS = shared ? 150 : 500; // how often to pass on what you're typing

let focusNext = null; // { id, at }: the line and position the cursor goes to once the page has caught up

/** Text you edit in place. Saves as you type, and live updates never disturb what you're typing. */
function Field({ value, onSave, onEmpty, onEnter, onErase, onKey, lineId, label, autofocus, className = '', ...rest }) {
  const [draft, setDraft] = useState(null); // null = show the stored value
  const ref = useRef();
  const timer = useRef();
  const waiting = useRef(null);
  const shown = draft ?? value ?? '';
  const commit = () => {
    clearTimeout(timer.current);
    timer.current = null;
    if (waiting.current !== null) onSave(waiting.current);
    waiting.current = null;
  };
  const latest = useRef(commit);
  latest.current = commit;
  useLayoutEffect(() => { if (autofocus) ref.current.focus(); return () => latest.current(); }, []);
  useLayoutEffect(() => {
    ref.current.style.height = 'auto';
    ref.current.style.height = `${ref.current.scrollHeight}px`;
  }, [shown]);
  useLayoutEffect(() => {
    if (!lineId || focusNext?.id !== lineId) return;
    const { at } = focusNext;
    focusNext = null;
    ref.current.focus();
    ref.current.setSelectionRange(at, at);
  });
  /** Drop what was typed but not saved, because the caller is saving it. */
  const settle = () => { clearTimeout(timer.current); timer.current = null; waiting.current = null; setDraft(null); };
  return html`<textarea ref=${ref} rows="1" aria-label=${label} class=${`field ${className}`} value=${shown} ...${rest}
    onInput=${(e) => {
      setDraft(e.target.value);
      waiting.current = e.target.value;
      timer.current ??= setTimeout(() => latest.current(), SAVE_MS);
    }}
    onKeyDown=${(e) => {
      if (e.isComposing) return;
      onKey?.(e, settle);
      if (onEnter && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onEnter(e.target); }
      if (onErase && e.key === 'Backspace' && !e.target.value) { e.preventDefault(); waiting.current = null; focusLine(e.target, -1); onErase(); }
    }}
    onBlur=${(e) => {
      commit();
      // Switching to another window also blurs, but leaves the line active.
      if (onEmpty && !e.target.value.trim() && document.activeElement !== e.target) onEmpty();
      setDraft(null);
    }} />`;
}

/** Move the cursor to another bullet in the same list, as in a document. */
function focusLine(el, step) {
  const lines = [...el.closest('ul').querySelectorAll('.line')];
  const to = lines[lines.indexOf(el) + step];
  if (!to) return;
  to.focus();
  to.setSelectionRange(to.value.length, to.value.length);
}

/** The empty bullet at the end of a list. Enter adds it and leaves you on a fresh one. */
function NewLine({ label, onAdd, onNest, onJoin, placeholder, children }) {
  const [text, setText] = useState('');
  const ref = useRef();
  const add = () => { if (text.trim()) { onAdd(text.trim()); setText(''); } };
  useLayoutEffect(() => {
    ref.current.style.height = 'auto';
    ref.current.style.height = `${ref.current.scrollHeight}px`;
  }, [text]);
  const onLeave = (e) => { if (!e.currentTarget.contains(e.relatedTarget)) add(); };
  return html`<li class="new" onfocusout=${onLeave}><span class="dot"></span><textarea ref=${ref} rows="1" class="field line" aria-label=${label} placeholder=${placeholder} value=${text}
    onInput=${(e) => setText(e.target.value)}
    onKeyDown=${(e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); }
      if (e.key === 'Tab' && !e.shiftKey && onNest) { e.preventDefault(); onNest(text); setText(''); }
      if (e.key === 'Backspace' && !text) { e.preventDefault(); focusLine(e.target, -1); }
      else if (e.key === 'Backspace' && onJoin && !e.target.selectionEnd) { e.preventDefault(); onJoin(text); setText(''); }
    }} />${children}</li>`;
}

const Box = ({ done }) => html`<svg class=${`box ${done ? 'full' : ''}`} viewBox="0 0 16 16" aria-hidden="true">
  <rect x="1" y="1" width="14" height="14" rx="2" />${done && html`<path d="M4 8.5 7 11.5 12.5 5" />`}</svg>`;

/** How a weekly goal went, in quarters. Hollow until scored. Double-click or Backspace clears it. */
function Score({ o }) {
  const blank = m.isBlank(o.score);
  const save = (score) => store.save('objectives', o.id, { score });
  const name = blank ? 'Not scored' : `${Math.round(o.score * 100)}%`;
  return html`<input type="range" min="0" max="1" step="0.25" class=${`score ${blank ? 'unscored' : ''}`} style=${`--score:${o.score || 0}`}
    title=${name} aria-label=${o.text} aria-valuetext=${name} value=${o.score || 0}
    onInput=${(e) => save(Number(e.target.value))}
    onClick=${(e) => blank && save(Number(e.target.value))} onDblClick=${() => save('')}
    onKeyDown=${(e) => {
      if (e.key === 'Backspace' || e.key === 'Delete') save('');
      else if (blank && ['Enter', ' ', 'Home', 'ArrowLeft', 'ArrowDown'].includes(e.key)) save(0); // already at 0, so no input event
    }} />`;
}

function SyncStatus({ status }) {
  if (sample) return html`<span class="sync">Sample <a href="./">exit</a></span>`;
  if (!shared) return html`<span class="sync">Saved in this browser</span>`;
  if (status.state === 'signed-out') return html`<span class="sync">${status.message || (backend.unsaved ? 'Not saved yet' : '')} <button type="button" onClick=${() => backend.signIn()}>Sign in</button></span>`;
  if (status.state === 'error') return html`<span class="sync bad" role="alert">Not saved, retrying. ${status.message}</span>`;
  return html`<span class="sync">${{ loading: 'Loading…', saving: 'Saving…', saved: backend.live ? 'Saved, live' : 'Saved' }[status.state]}</span>`;
}

// ---- check-in ----

const nextOrder = (list) => Math.max(0, ...list.map((o) => Number(o.order) || 0)) + 1;
const weeklyGoal = ({ weekId, personId, text, goalId = '', carriedFrom = '', indent = 0 }) =>
  ({ weekId, personId, goalId, text, score: '', note: '', carriedFrom, indent });
const addWeekly = (fields) => store.save('objectives', m.newId(), {
  ...weeklyGoal(fields), order: nextOrder(m.objectives(store.data, fields.weekId, fields.personId)),
});
/** Change the list a weekly goal is in, then put the cursor somewhere. */
function editList({ weekId, personId }, change, focus) {
  const before = m.objectives(store.data, weekId, personId);
  for (const [id, patch] of m.listChanges(before, change(before))) store.save('objectives', id, patch);
  focusNext = focus;
}
/** Add a line below `above`, with the cursor in it. */
function addLine(above, { text = '', indent, goalId }, at = 0) {
  const id = m.newId();
  editList(above, (list) => m.insertAfter(list, above.id, { id, ...weeklyGoal({ ...above, carriedFrom: '', text, indent, goalId }) }), { id, at });
}
/** What the empty bullet after `above` does when it is nested, or joined to the line before. */
const afterLast = (above) => above && {
  onNest: (text) => addLine(above, { text, indent: 1 }, text.length),
  onJoin: (text) => editList(above, (list) => list.map((o) => (o.id === above.id ? { ...o, text: o.text + text } : o)), { id: above.id, at: above.text.length }),
};
function addGoal(data, personId, title, from) {
  const id = m.newId();
  store.save('goals', id, { personId, title, doneWhen: '', ...m.defaultPeriod(from), status: 'open', order: nextOrder(m.goalsOf(data, personId)) });
  return id;
}

/** Notes under a bullet, one per line. Hidden behind the word "note" until there is one, and again once emptied. */
function useNote(value, label, onSave) {
  const [open, setOpen] = useState(false);
  const show = open || !m.isBlank(value);
  const close = () => { if (!m.isBlank(value)) onSave(''); setOpen(false); };
  return {
    button: !show && html`<button type="button" class="aside" aria-label=${`Add a ${label.toLowerCase()}`} onClick=${() => setOpen(true)}>note</button>`,
    field: show && html`<${Field} className="aside" label=${label} value=${value} autofocus=${open} onFocus=${() => setOpen(true)}
      onSave=${(v) => onSave(v.trim() ? v : '')} onErase=${close} onEmpty=${close} />`,
  };
}

const nesting = (o) => ({ style: `--depth:${m.depth(o)}`, 'aria-level': m.depth(o) + 1 });

/** Which longer goal a weekly one works towards. Only outermost goals have a link. */
function LinkPicker({ data, o, goals }) {
  const options = data.goals.filter((g) => !g.deleted && (goals.includes(g) || g.id === o.goalId));
  if (m.depth(o) || !options.length) return null;
  return html`<select class=${`aside link ${o.goalId ? '' : 'unset'}`} aria-label=${`Longer goal for ${o.text}`} value=${o.goalId || ''}
    onChange=${(e) => store.save('objectives', o.id, { goalId: e.target.value })}>
    <option value="">${o.goalId ? 'none' : 'link'}</option>
    ${options.map((g) => html`<option key=${g.id} value=${g.id}>${g.title}</option>`)}
  </select>`;
}

function PastGoal({ o, onCarry, children }) {
  const note = useNote(o.note, `Note on ${o.text}`, (v) => store.save('objectives', o.id, { note: v }));
  return html`<li ...${nesting(o)}>
    <${Score} o=${o} />
    <div class="body">
      <div class="goal-line"><p>${o.text}${!m.isBlank(o.score) && note.button && html` ${note.button}`}${onCarry && html` <button type="button" class="aside" onClick=${onCarry}>carry over</button>`}</p>${children}</div>
      ${note.field}
    </div></li>`;
}

function LastWeek({ data, week, person, goals }) {
  const last = m.lastWeekWithGoals(data, week, person.id);
  if (!last) return null;
  const list = m.objectives(data, last, person.id);
  const mine = m.objectives(data, week, person.id);
  const carried = (o) => mine.some((x) => x.carriedFrom === o.id);
  // Whatever is nested under it comes along, except what is done or already here.
  const carry = (o) => {
    for (const x of m.withNested(list, o.id)) {
      if (x !== o && (x.score >= 1 || carried(x))) continue;
      addWeekly({ weekId: week, personId: person.id, text: x.text, carriedFrom: x.id, indent: m.depth(x) - m.depth(o), goalId: x === o ? m.outermost(list, o.id).goalId : '' });
    }
  };
  const canCarry = (o) => !m.isBlank(o.score) && o.score < 1 && !carried(o);
  return html`<h3>${m.daysBetween(m.weekOf(last), m.weekOf(week)) === 7 ? 'Last week' : `Week of ${m.fmt(m.weekOf(last))}`}</h3>
    <ul>${list.filter((o) => o.text).map((o) => html`<${PastGoal} key=${o.id} o=${o} onCarry=${canCarry(o) && (() => carry(o))}><${LinkPicker} ...${{ data, o, goals }} /><//>`)}</ul>`;
}

/** "2 of 5" milestones, or "3 done" for weekly goals when there are no milestones. */
function Progress({ data, goal, week }) {
  const { done, total } = m.progress(data, goal.id, week);
  if (!total && !done) return null;
  const what = total ? `${done} of ${total}` : `${done} done`;
  return html`<span title=${total ? 'Milestones' : 'Weekly goals'}>${what}</span>`;
}

function addMilestone(goal, title = '') {
  const id = m.newId();
  store.save('milestones', id, { goalId: goal.id, title, date: '', done: false, doneOn: '', order: nextOrder(m.milestones(store.data, goal.id)) });
  return id;
}
const startMilestone = (goal) => { focusNext = { id: addMilestone(goal), at: 0 }; };

/** `week` is the check-in it is shown at, so ticking it off counts there. */
function Milestone({ s, goal, week = '', nested, onEnter = (el) => focusLine(el, 1) }) {
  const save = (fields) => store.save('milestones', s.id, fields);
  const remove = () => store.remove('milestones', s.id);
  const now = m.today();
  return html`<li style=${`--depth:${nested ? 1 : 0}`}>
    <button type="button" class="check" aria-pressed=${Boolean(s.done)} aria-label=${`${s.title}: done`}
      onClick=${() => save({ done: !s.done, doneOn: s.done ? '' : week > now ? week : now })}><${Box} done=${s.done} /></button>
    <div class="body goal-line">
      <${Field} className="line" lineId=${s.id} label="Milestone" value=${s.title} onEnter=${onEnter} onErase=${remove} onEmpty=${remove}
        onSave=${(t) => t.trim() && save({ title: t.trim() })} />
      <${DateInput} label=${`Date for ${s.title}`} value=${s.date || ''} min=${goal.start || undefined} max=${goal.end || undefined} onSave=${(date) => save({ date })} />
    </div></li>`;
}

function LongerGoal({ data, week, g, onEdit }) {
  const id = `${week}|${g.id}`;
  const now = data.progress.find((p) => p.id === id) || {};
  const note = useNote(now.note, `Note on ${g.title}`, (v) => store.save('progress', id, { weekId: week, goalId: g.id, note: v }));
  const steps = m.milestonesAt(data, g.id, week);
  const past = week < m.weekOf(m.today()); // only shows what was ticked off then, so a new one would not appear
  return html`<li><span class="dot"></span>
    <div class="body">
      <div class="goal-line">
        <${Field} className="line" label="Longer goal" value=${g.title} onEnter=${(el) => focusLine(el, 1)} onErase=${() => store.remove('goals', g.id)}
          onSave=${(t) => t.trim() && store.save('goals', g.id, { title: t.trim() })} />
        <span class="aside details">
          ${!past && html`<button type="button" class="aside sub" aria-label=${`Add a milestone to ${g.title}`} onMouseDown=${(e) => e.preventDefault()} onClick=${() => startMilestone(g)}>milestone</button>`}
          ${note.button}
          <button type="button" class="aside" aria-label=${`Edit ${g.title}`} onClick=${() => onEdit(g)}>by ${m.fmt(g.end)}</button>
          <${Progress} data=${data} goal=${g} week=${week} /></span>
      </div>
      ${note.field}
    </div></li>
    ${steps.map((s, i) => html`<${Milestone} key=${s.id} s=${s} goal=${g} week=${week} nested
      onEnter=${(el) => (!past && i === steps.length - 1 && el.value.trim() ? startMilestone(g) : focusLine(el, 1))} />`)}`;
}

function LongerGoals({ data, week, person, goals, onEdit }) {
  return html`<h3>Longer goals</h3>
    <ul>
      ${goals.map((g) => html`<${LongerGoal} key=${g.id} ...${{ data, week, g, onEdit }} />`)}
      <${NewLine} label="New longer goal" onAdd=${(title) => addGoal(data, person.id, title, week)} />
    </ul>`;
}

/**
 * A weekly goal you can edit like a line in a document. `rows` are the lines shown for its week, `end` means
 * only the empty bullet follows, `goalId` is what a new line next to it links to. `children` go beside outermost goals.
 */
function GoalLine({ o, rows, end, goalId = '', label, children }) {
  const depth = m.depth(o);
  const above = rows[rows.indexOf(o) - 1];
  const onKey = (e, settle) => {
    const el = e.target;
    const { value, selectionStart: from, selectionEnd: to } = el;
    const blank = !value.trim();
    const edit = (change, focus = { id: o.id, at: from }) => {
      e.preventDefault();
      settle();
      editList(o, (list) => change(list.map((x) => (x.id === o.id ? { ...x, text: value } : x))), focus);
    };
    // Leaving an empty line removes it, and the empty bullet below is already where you want to be.
    const unnest = () => {
      if (blank && end && depth === 1) { e.preventDefault(); focusLine(el, 1); }
      else edit((list) => m.unnest(list, o.id));
    };
    if (e.key === 'Tab' && !e.shiftKey && above && depth <= m.depth(above)) edit((list) => m.nest(list, o.id, above.id));
    else if (e.key === 'Tab' && e.shiftKey && depth) unnest();
    else if (e.key === 'Backspace' && !to) {
      if (depth) unnest();
      else if (above) edit((list) => m.joinUp(list, o.id, above.id), above.text.trim() ? { id: above.id, at: above.text.length } : undefined);
      else if (blank) { e.preventDefault(); focusLine(el, 1); }
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (blank) { if (depth) unnest(); return; }
      if (end && !depth && from === value.length) return focusLine(el, 1);
      const line = (text, indent) => ({ id: m.newId(), ...weeklyGoal({ ...o, carriedFrom: '', text, indent, goalId: indent ? '' : goalId }) });
      if (!to) return edit((list) => list.toSpliced(list.findIndex((x) => x.id === o.id), 0, line('', depth)));
      const id = m.newId();
      edit((list) => m.insertAfter(
        list.map((x) => (x.id === o.id ? { ...x, text: value.slice(0, from) } : x)), o.id,
        { ...line(value.slice(to), depth + (m.withNested(list, o.id).length > 1)), id },
      ), { id, at: 0 });
    }
  };
  const addSub = () => {
    const list = m.objectives(store.data, o.weekId, o.personId);
    addLine(m.withNested(list, o.id).at(-1), { indent: 1 });
  };
  return html`<li ...${nesting(o)}><span class="dot"></span>
    <div class="body goal-line">
      <${Field} className="line" lineId=${o.id} label=${label} value=${o.text} onKey=${onKey} onEmpty=${() => store.remove('objectives', o.id)}
        onSave=${(t) => t.trim() && store.save('objectives', o.id, { text: t.trim() })} />
      ${!depth && html`<button type="button" class="aside sub touch" aria-label=${`Add a sub-goal to ${o.text}`} onMouseDown=${(e) => e.preventDefault()} onClick=${addSub}>sub-goal</button>${children}`}
    </div></li>`;
}

function ThisWeek({ data, week, person, goals }) {
  const list = m.objectives(data, week, person.id);
  return html`<h3>This week</h3>
    <ul>
      ${list.map((o, i) => html`<${GoalLine} key=${o.id} o=${o} rows=${list} end=${i === list.length - 1} label="Goal for this week">
        <${LinkPicker} ...${{ data, o, goals }} /><//>`)}
      <${NewLine} label="New goal for this week" ...${afterLast(list.at(-1))} onAdd=${(text) => addWeekly({ weekId: week, personId: person.id, text })} />
    </ul>`;
}

/** The one flourish: a highlighter stroke across whoever has the floor. Drawn when they take it. */
const Highlight = () => html`<svg class="highlight" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
  <path d="M1.5 4.6 C22 2.6 55 3.4 98 1.6 L99.4 5 97.8 8.6 99.2 12.4 98 17 C70 18.6 34 17.6 2 19 L.6 15.2 2 11.4 .4 8 Z" /></svg>`;

function Person({ data, week, person, onEdit }) {
  const e = m.entry(data, week, person.id);
  const goals = m.activeGoals(data, person.id, week);
  const text = (field, label) => html`<${Field} label=${`${person.name}: ${label}`} value=${e[field]}
    onSave=${(v) => store.save('entries', `${week}|${person.id}`, { weekId: week, personId: person.id, [field]: v })} />`;
  return html`<section aria-label=${person.name}>
    <div class="motto"><b>Motto:</b>${text('motto', 'motto')}</div>
    <${LastWeek} ...${{ data, week, person, goals }} />
    <h3>Notes</h3>${text('lookingBack', 'notes')}
    <${LongerGoals} ...${{ data, week, person, goals, onEdit }} />
    <${ThisWeek} ...${{ data, week, person, goals }} />
    <h3>Coming up</h3>${text('comingUp', 'coming up')}
  </section>`;
}

const People = ({ everyone, person, onPick }) => html`<nav class="people" aria-label="People">
  ${everyone.map((p, i) => html`<button key=${p.id} type="button" class=${`ink-${i % 4}`} aria-current=${p === person ? 'true' : undefined} onClick=${() => onPick(p)}>
    ${p === person && html`<${Highlight} />`}${p.name}</button>`)}
</nav>`;

function CheckIn({ data, date, everyone, person, onEdit }) {
  const all = m.weeks(data);
  const current = m.weekId(data, m.today());
  const week = all.includes(date) ? date : current;
  const at = week === current ? 'now' : week; // so a page left open moves on to the new week
  const next = everyone[everyone.indexOf(person) + 1];
  return html`
    <div class="date">
      <select aria-label="Week" value=${week} onChange=${(e) => go(e.target.value === current ? 'now' : e.target.value, person.id)}>
        ${[...all].reverse().map((w) => html`<option key=${w} value=${w}>${m.fmtWeek(w)}</option>`)}
      </select>${week !== current && html`<button type="button" onClick=${() => go('now', person.id)}>This week</button>`}
    </div>
    <${People} ...${{ everyone, person }} onPick=${(p) => go(at, p.id)} />
    <${Person} key=${week + person.id} ...${{ data, week, person, onEdit }} />
    ${next && html`<p class="next"><button type="button" onClick=${() => { go(at, next.id); scrollTo(0, 0); }}>Next: ${next.name}</button></p>`}`;
}

// ---- longer goals ----

/** A date you can leave blank. Saved on leaving it, so a half-typed one never reorders the list. */
function DateInput({ value, label, onSave, min = '2000-01-01', max = '2099-12-31' }) {
  const [draft, setDraft] = useState(null);
  return html`<input type="date" min=${min} max=${max} class=${`aside link ${value ? '' : 'unset'}`} aria-label=${label} value=${draft ?? value}
    onInput=${(e) => setDraft(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && e.target.reportValidity() && e.target.blur()}
    onBlur=${(e) => { if (draft !== null && draft !== value && e.target.validity.valid) onSave(draft); setDraft(null); }} />`;
}

function Milestones({ data, goal }) {
  return html`<h4 class="aside">Milestones</h4>
    <ul>
      ${m.milestones(data, goal.id).map((s) => html`<${Milestone} key=${s.id} s=${s} goal=${goal} />`)}
      <${NewLine} label=${`New milestone for ${goal.title}`} onAdd=${(title) => addMilestone(goal, title)} />
    </ul>`;
}

/** Weekly goals towards a longer one: how past weeks went, then this week on. */
function Plan({ data, goal }) {
  const weeks = m.comingWeeks(data);
  const [picked, setPicked] = useState('');
  const target = weeks.includes(picked) ? picked : weeks[0];
  const linked = (week) => m.linkedTo(m.objectives(data, week, goal.personId), goal.id);
  const thisWeek = m.weekOf(m.today());
  const past = m.weeks(data).filter((w) => w < thisWeek).flatMap(linked).filter((o) => o.text);
  const list = m.weeks(data).filter((w) => w >= thisWeek).map(linked).filter((rows) => rows.length);
  const move = (o, weekId) => {
    for (const { id } of m.withNested(m.objectives(store.data, o.weekId, o.personId), o.id)) {
      store.save('objectives', id, { weekId, order: nextOrder(m.objectives(store.data, weekId, o.personId)) });
    }
  };
  const pick = (value, label, onPick) => html`<select class="aside link" aria-label=${label} value=${value} onChange=${onPick}>
    ${[...new Set([...weeks, value])].sort().map((w) => html`<option key=${w} value=${w}>${m.weekName(w)}</option>`)}</select>`;
  return html`<h4 class="aside">Weekly goals</h4>
    <ul>
      ${past.map((o) => html`<li key=${o.id} ...${nesting(o)}><${Score} o=${o} />
        <div class="body goal-line"><p>${o.text}</p>${!m.depth(o) && html`<span class="aside">${m.weekName(o.weekId)}</span>`}</div></li>`)}
      ${m.isOpen(goal) && html`${list.map((rows, n) => rows.map((o, i) => html`<${GoalLine} key=${o.id} o=${o} rows=${rows} end=${n === list.length - 1 && i === rows.length - 1} goalId=${goal.id} label="Weekly goal">
        ${pick(o.weekId, `Week for ${o.text}`, (e) => move(o, e.target.value))}<//>`))}
      <${NewLine} label=${`New weekly goal for ${goal.title}`} ...${afterLast(linked(target).at(-1))} onAdd=${(text) => addWeekly({ weekId: target, personId: goal.personId, goalId: goal.id, text })}>
        ${pick(target, 'Week for the new goal', (e) => { setPicked(e.target.value); e.target.closest('li').querySelector('.line').focus(); })}
      <//>`}
    </ul>`;
}

/** One person's goals as rows on a shared time axis. A row opens to show what is inside. */
function Goals({ data, everyone, person, onEdit }) {
  const [closed, setClosed] = useState(false);
  const [open, setOpen] = useState([]);
  const toggle = (id) => setOpen(open.includes(id) ? open.filter((o) => o !== id) : [...open, id]);
  const now = m.today();
  const all = m.goalsOf(data, person.id);
  const goals = all.filter((g) => closed || m.isOpen(g));
  const dates = [now, m.addDays(now, 28), ...goals.flatMap((g) => [g.start, g.end, ...m.milestones(data, g.id).map((s) => s.date)])].filter(Boolean).sort();
  const from = dates[0], to = dates.at(-1);
  const span = m.daysBetween(from, to) + 1;
  const x = (iso) => (Math.max(0, Math.min(span, m.daysBetween(from, iso))) / span) * 100;
  const months = [];
  for (let d = from.slice(0, 7) + '-01'; d <= to; d = m.addDays(d, 32).slice(0, 7) + '-01') if (d > from) months.push(d);
  const labels = [...(!months.length || x(months[0]) > 8 ? [from] : []), ...months.filter((d) => x(d) < 94)];
  const mondays = [];
  const every = Math.ceil(span / 7 / 12) * 7; // no more labels than fit
  for (let d = m.weekOf(m.addDays(from, 6)); d <= to; d = m.addDays(d, every)) if (x(d) < 97 && Math.abs(x(d) - x(now)) > 7) mondays.push(d);
  const move = (e, i, step) => {
    const button = e.currentTarget;
    const list = [...goals];
    list.splice(i + step, 0, ...list.splice(i, 1));
    list.forEach((g, n) => { if (g.order !== n + 1) store.save('goals', g.id, { order: n + 1 }); });
    requestAnimationFrame(() => button.focus()); // moving it on the page drops focus
  };
  return html`
    <${People} ...${{ everyone, person }} onPick=${(p) => go('goals', p.id)} />
    <div class="gantt">
      <div class="axis" aria-hidden="true">
        <div>${labels.map((d) => html`<span key=${d} style=${`left:${x(d)}%`}>${m.fmt(d, { month: 'short' })}</span>`)}</div>
        <div>${mondays.map((d) => html`<span key=${d} style=${`left:${x(d)}%`}>${m.fmt(d, { day: 'numeric' })}</span>`)}<b style=${`left:${x(now)}%`}>${m.fmt(now, { day: 'numeric' })}</b></div>
      </div>
      <div class="grid" aria-hidden="true">${months.map((d) => html`<i key=${d} style=${`left:${x(d)}%`}></i>`)}<i class="now" style=${`left:${x(now)}%`}></i></div>
      ${goals.map((g, i) => {
        const { done, total } = m.progress(data, g.id);
        const dates = `${m.fmt(g.start)} – ${m.fmt(g.end)}`;
        const isOpen = open.includes(g.id);
        return html`<section key=${g.id} class="goal" aria-label=${g.title}>
          <div class="row">
            <div class="name">
              <h3><button type="button" class="plain" aria-expanded=${isOpen} onClick=${() => toggle(g.id)}>${g.title}</button></h3>
              ${goals.length > 1 && html`<span class="move aside">
                <button type="button" class="plain" aria-label=${`Move ${g.title} up`} disabled=${i === 0} onClick=${(e) => move(e, i, -1)}>↑</button>
                <button type="button" class="plain" aria-label=${`Move ${g.title} down`} disabled=${i === goals.length - 1} onClick=${(e) => move(e, i, 1)}>↓</button></span>`}
              <span class="aside">${m.isOpen(g) ? html`<${Progress} data=${data} goal=${g} />` : g.status === 'done' ? 'finished' : 'let go'}</span>
            </div>
            <div class="track" onClick=${() => toggle(g.id)}>
              <div class="bar" title=${dates} style=${`left:${x(g.start)}%;width:${x(m.addDays(g.end, 1)) - x(g.start)}%`}><i style=${`width:${total ? (done / total) * 100 : 0}%`}></i></div>
              ${m.milestones(data, g.id).filter((s) => s.date).map((s) => { const t = `${m.fmt(s.date)}: ${s.title}${s.done ? ' (done)' : ''}`; return html`<i key=${s.id} class=${`mile ${s.done ? 'full' : ''}`} style=${`left:${x(s.date)}%`} role="img" aria-label=${t} title=${t}></i>`; })}
            </div>
          </div>
          ${isOpen && html`<div class="inside">
            <button type="button" class="aside" aria-label=${`Edit ${g.title}`} onClick=${() => onEdit(g)}>${dates}</button>
            <${Milestones} ...${{ data, goal: g }} />
            <${Plan} ...${{ data, goal: g }} />
          </div>`}
        </section>`;
      })}
      <ul class="new-goal"><${NewLine} key=${person.id} label="New longer goal" placeholder="New goal" onAdd=${(title) => setOpen([...open, addGoal(data, person.id, title, now)])} /></ul>
    </div>
    ${all.some((g) => !m.isOpen(g)) && html`<label class="aside"><input type="checkbox" checked=${closed} onChange=${(e) => setClosed(e.target.checked)} /> show finished</label>`}`;
}

function GoalDialog({ goal, onClose }) {
  const ref = useRef();
  const [f, setF] = useState({ ...goal, status: goal.status || 'open' });
  const set = (patch) => setF({ ...f, ...patch });
  useEffect(() => { ref.current.showModal(); }, []);
  const bad = !f.title.trim() || !f.start || !f.end || f.end < f.start;
  const submit = (e) => {
    e.preventDefault();
    if (bad) return;
    store.save('goals', goal.id, { title: f.title.trim(), doneWhen: f.doneWhen.trim(), start: f.start, end: f.end, status: f.status });
    onClose();
  };
  return html`<dialog ref=${ref} onClose=${onClose} aria-label="Longer goal">
    <form onSubmit=${submit}>
      <label>Goal<input required value=${f.title} onInput=${(e) => set({ title: e.target.value })} /></label>
      <label>Done when<input value=${f.doneWhen} onInput=${(e) => set({ doneWhen: e.target.value })} /></label>
      <div class="presets">${m.periodPresets(m.today()).map((p) => html`<button key=${p.label} type="button" aria-pressed=${p.start === f.start && p.end === f.end} onClick=${() => set({ start: p.start, end: p.end })}>${p.label}</button>`)}</div>
      <div class="dates">
        <label>From<input type="date" required value=${f.start} onInput=${(e) => set({ start: e.target.value })} /></label>
        <label>To<input type="date" required min=${f.start} value=${f.end} onInput=${(e) => set({ end: e.target.value })} /></label>
      </div>
      <label>Status<select value=${f.status} onChange=${(e) => set({ status: e.target.value })}>
        <option value="open">In progress</option><option value="done">Finished</option><option value="dropped">Let go</option></select></label>
      <div class="actions">
        <button type="submit" disabled=${bad}>Save</button>
        <button type="button" onClick=${() => ref.current.close()}>Cancel</button>
        <button type="button" class="aside" onClick=${() => { store.remove('goals', goal.id); onClose(); }}>Delete</button>
      </div>
    </form>
  </dialog>`;
}

/** Check-ins worth copying into an empty Sheet: the doc import if this computer has it, or this browser's own. */
async function findOldCheckIns() {
  const res = await fetch('data/local.json', { cache: 'no-store' }).catch(() => null);
  const imported = res?.ok ? await res.json().catch(() => null) : null;
  if (imported?.weeks?.length) return { data: imported, from: 'the old doc' };
  const mine = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
  // Early versions could save the made-up sample here. It must never reach the Sheet.
  if (!mine?.weeks?.length || mine.people.some((p) => p.id === 'maya')) return null;
  return { data: mine, from: 'this browser' };
}

function CopyToSheet({ data }) {
  const [old, setOld] = useState(null);
  const empty = Boolean(shared) && store.status.state === 'saved' && !data.people.length;
  useEffect(() => { if (empty) findOldCheckIns().then(setOld); }, [empty]);
  if (!empty || !old) return null;
  const copy = () => { for (const t of Object.keys(m.TABLES)) for (const { id, ...row } of old.data[t] || []) store.save(t, id, m.cleanRow(t, row)); };
  return html`<p>The Sheet is empty. <button type="button" onClick=${copy}>Copy in ${old.data.weeks.length} check-ins from ${old.from}</button></p>`;
}

function App() {
  const [, refresh] = useState(0);
  const [route, setRoute] = useState(readRoute);
  const [editing, setEditing] = useState(null);
  useEffect(() => {
    const stop = store.subscribe(() => refresh((n) => n + 1));
    const onHash = () => setRoute(readRoute());
    addEventListener('hashchange', onHash);
    refresh((n) => n + 1);
    return () => { stop(); removeEventListener('hashchange', onHash); };
  }, []);
  const { data, status } = store;
  const waiting = !data.people.length && status.state !== 'saved';
  const [page, who] = route.split('/');
  const onGoals = page === 'goals';
  const lastWeek = useRef('now');
  if (page && !onGoals) lastWeek.current = page;
  const everyone = m.people(data);
  const person = everyone.find((p) => p.id === who) || everyone[0];
  const shown = { data, everyone, person, onEdit: setEditing };
  return html`
    <header>
      <nav><a href=${`#/${lastWeek.current}/${person?.id ?? ''}`} aria-current=${onGoals ? undefined : 'page'}>Check-in</a> <a href=${`#/goals/${person?.id ?? ''}`} aria-current=${onGoals ? 'page' : undefined}>Longer goals</a></nav>
      <${SyncStatus} status=${status} />
    </header>
    <main>
      <${CopyToSheet} data=${data} />
      ${!waiting && (!person ? (shared
        ? html`<p>No one here yet. Each person needs a row in the Sheet's “people” tab, with an id, name and order.</p>`
        : html`<p>No check-ins here yet. <a href="?sample">See a sample</a></p>`)
        : onGoals ? html`<${Goals} ...${shown} />` : html`<${CheckIn} ...${shown} date=${page} />`)}
    </main>
    ${editing && html`<${GoalDialog} key=${editing.id} goal=${editing} onClose=${() => setEditing(null)} />`}`;
}

const root = document.getElementById('app');
root.textContent = '';
render(html`<${App} />`, root);
