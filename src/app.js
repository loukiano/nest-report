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


// ---- routing: #/<date>/<person> for a check-in, #/goals for the timeline ----
const readRoute = () => location.hash.replace(/^#\/?/, '');
const go = (...to) => { location.hash = `#/${to.join('/')}`; };

// ---- small pieces ----

const SAVE_MS = shared ? 150 : 500; // how often to pass on what you're typing

/** Text you edit in place. Saves as you type, and live updates never disturb what you're typing. */
function Field({ value, onSave, onEmpty, onEnter, onErase, label, autofocus, className = '', ...rest }) {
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
  return html`<textarea ref=${ref} rows="1" aria-label=${label} class=${`field ${className}`} value=${shown} ...${rest}
    onInput=${(e) => {
      setDraft(e.target.value);
      waiting.current = e.target.value;
      timer.current ??= setTimeout(() => latest.current(), SAVE_MS);
    }}
    onKeyDown=${(e) => {
      if (onEnter && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onEnter(e.target); }
      if (onErase && e.key === 'Backspace' && !e.target.value) { e.preventDefault(); waiting.current = null; focusLine(e.target, -1); onErase(); }
    }}
    onBlur=${() => { commit(); if (onEmpty && draft !== null && !draft.trim()) onEmpty(); setDraft(null); }} />`;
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
function NewLine({ label, onAdd }) {
  const [text, setText] = useState('');
  const ref = useRef();
  const add = () => { if (text.trim()) { onAdd(text.trim()); setText(''); } };
  useLayoutEffect(() => {
    ref.current.style.height = 'auto';
    ref.current.style.height = `${ref.current.scrollHeight}px`;
  }, [text]);
  return html`<li class="new"><span class="dot"></span><textarea ref=${ref} rows="1" class="field line" aria-label=${label} value=${text}
    onInput=${(e) => setText(e.target.value)} onBlur=${add}
    onKeyDown=${(e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); }
      if (e.key === 'Backspace' && !text) { e.preventDefault(); focusLine(e.target, -1); }
    }} /></li>`;
}

const SHAPES = { Done: 'M4 8.5 7 11.5 12.5 5', Partly: 'M4.5 8.2h7', 'Not done': 'M5 5l6 6M11 5l-6 6' };
function Box({ score }) {
  const name = m.scoreName(score);
  return html`<svg class=${`box ${name === 'Done' ? 'full' : ''}`} viewBox="0 0 16 16" aria-hidden="true">
    <rect x="1" y="1" width="14" height="14" rx="2" />${SHAPES[name] && html`<path d=${SHAPES[name]} />`}</svg>`;
}

// Clicking a box steps through: blank, done, partly, not done, blank.
const NEXT = { 'Not scored': 1, Done: 0.5, Partly: 0, 'Not done': '' };

function SyncStatus({ status }) {
  if (sample) return html`<span class="sync">Sample <a href="./">exit</a></span>`;
  if (!shared) return html`<span class="sync">Saved in this browser</span>`;
  if (status.state === 'signed-out') return html`<span class="sync">${status.message || (backend.unsaved ? 'Not saved yet' : '')} <button type="button" onClick=${() => backend.signIn()}>Sign in</button></span>`;
  if (status.state === 'error') return html`<span class="sync bad" role="alert">Not saved, retrying. ${status.message}</span>`;
  return html`<span class="sync">${{ loading: 'Loading…', saving: 'Saving…', saved: backend.live ? 'Saved, live' : 'Saved' }[status.state]}</span>`;
}

// ---- check-in ----

function startWeek(data) {
  const date = m.today();
  if (!m.weeks(data).some((w) => w.id === date)) {
    store.save('weeks', date, { date, deleted: false });
    // Create everyone's entry up front so two people never create the same row.
    for (const p of m.people(data)) store.save('entries', `${date}|${p.id}`, { weekId: date, personId: p.id });
  }
  go(date, m.people(data)[0].id);
}

const nextOrder = (list) => Math.max(0, ...list.map((o) => Number(o.order) || 0)) + 1;

/** A small line under a bullet. Hidden behind the word "note" until there is one. */
function useNote(value, label, onSave) {
  const [open, setOpen] = useState(false);
  const show = open || !m.isBlank(value);
  return {
    button: !show && html`<button type="button" class="aside" aria-label=${`Add a ${label.toLowerCase()}`} onClick=${() => setOpen(true)}>note</button>`,
    field: show && html`<${Field} className="aside" label=${label} value=${value} onSave=${onSave} autofocus=${open} onEnter=${(el) => el.blur()} />`,
  };
}

function PastGoal({ o, onCarry }) {
  const name = m.scoreName(o.score);
  const note = useNote(o.note, `Note on ${o.text}`, (v) => store.save('objectives', o.id, { note: v }));
  return html`<li>
    <button type="button" class="check" title=${name} aria-label=${`${o.text}: ${name}`} onClick=${() => store.save('objectives', o.id, { score: NEXT[name] })}><${Box} score=${o.score} /></button>
    <div class="body">
      <p>${o.text}${name !== 'Not scored' && note.button && html` ${note.button}`}${onCarry && html` <button type="button" class="aside" onClick=${onCarry}>carry over</button>`}</p>
      ${note.field}
    </div></li>`;
}

function LastWeek({ data, week, prev, person }) {
  const list = m.objectives(data, prev.id, person.id);
  const mine = m.objectives(data, week.id, person.id);
  if (!list.length) return null;
  const carry = (o) => store.save('objectives', m.newId(), {
    weekId: week.id, personId: person.id, goalId: o.goalId || '', text: o.text, score: '', note: '', carriedFrom: o.id, order: nextOrder(mine),
  });
  const canCarry = (o) => !m.isBlank(o.score) && o.score < 1 && !mine.some((x) => x.carriedFrom === o.id);
  return html`<h3>Last week</h3>
    <ul>${list.map((o) => html`<${PastGoal} key=${o.id} o=${o} onCarry=${canCarry(o) && (() => carry(o))} />`)}</ul>`;
}

function LongerGoal({ data, week, g, onEdit }) {
  const id = `${week.id}|${g.id}`;
  const now = data.progress.find((p) => p.id === id) || {};
  const shown = m.isBlank(now.percent) ? m.progressAsOf(data, g.id, week.date)?.percent ?? 0 : now.percent;
  const save = (fields) => store.save('progress', id, { weekId: week.id, goalId: g.id, ...fields });
  const note = useNote(now.note, `Note on ${g.title}`, (v) => save({ note: v, ...(m.isBlank(now.percent) && { percent: shown }) }));
  return html`<li><span class="dot"></span>
    <div class="body">
      <div class="goal-line">
        <${Field} className="line" label="Longer goal" value=${g.title} onEnter=${(el) => focusLine(el, 1)}
          onSave=${(t) => t.trim() && store.save('goals', g.id, { title: t.trim() })} />
        <span class="aside details">${note.button}
          <button type="button" class="aside" aria-label=${`Edit ${g.title}`} onClick=${() => onEdit(g)}>by ${m.fmt(g.end)}</button>
          <${Percent} value=${shown} label=${`Progress on ${g.title}`} onSave=${(percent) => save({ percent })} /></span>
      </div>
      ${note.field}
    </div></li>`;
}

function LongerGoals({ data, week, person, goals, onEdit }) {
  return html`<h3>Longer goals</h3>
    <ul>
      ${goals.map((g) => html`<${LongerGoal} key=${g.id} ...${{ data, week, g, onEdit }} />`)}
      <${NewLine} label="New longer goal" onAdd=${(title) => store.save('goals', m.newId(), { personId: person.id, title, doneWhen: '', ...m.defaultPeriod(week.date), status: 'open' })} />
    </ul>`;
}

function Percent({ value, label, onSave }) {
  const [draft, setDraft] = useState(null);
  const commit = () => {
    if (draft !== null && draft !== '') onSave(Math.max(0, Math.min(100, Math.round(Number(draft)))));
    setDraft(null);
  };
  return html`<label class="percent"><input type="number" min="0" max="100" step="5" aria-label=${label} value=${draft ?? value}
    onInput=${(e) => setDraft(e.target.value)} onChange=${commit} onBlur=${commit}
    onKeyDown=${(e) => e.key === 'Enter' && e.target.blur()} />%</label>`;
}

function ThisWeek({ data, week, person, goals }) {
  const list = m.objectives(data, week.id, person.id);
  return html`<h3>This week</h3>
    <ul>
      ${list.map((o) => {
        const options = data.goals.filter((g) => !g.deleted && (goals.includes(g) || g.id === o.goalId));
        const remove = () => store.remove('objectives', o.id);
        return html`<li key=${o.id}><span class="dot"></span>
          <div class="body goal-line">
            <${Field} className="line" label="Goal for this week" value=${o.text} onEnter=${(el) => focusLine(el, 1)} onErase=${remove} onEmpty=${remove}
              onSave=${(t) => t.trim() && store.save('objectives', o.id, { text: t.trim() })} />
            ${options.length > 0 && html`<select class=${`aside link ${o.goalId ? '' : 'unset'}`} aria-label=${`Longer goal for ${o.text}`} value=${o.goalId || ''}
              onChange=${(e) => store.save('objectives', o.id, { goalId: e.target.value })}>
              <option value="">${o.goalId ? 'none' : 'link'}</option>
              ${options.map((g) => html`<option key=${g.id} value=${g.id}>${g.title}</option>`)}
            </select>`}
          </div></li>`;
      })}
      <${NewLine} label="New goal for this week" onAdd=${(text) => store.save('objectives', m.newId(), {
        weekId: week.id, personId: person.id, goalId: '', text, score: '', note: '', carriedFrom: '', order: nextOrder(list) })} />
    </ul>`;
}

/** The one flourish: a highlighter stroke across whoever has the floor. Drawn when they take it. */
const Highlight = () => html`<svg class="highlight" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
  <path d="M1.5 4.6 C22 2.6 55 3.4 98 1.6 L99.4 5 97.8 8.6 99.2 12.4 98 17 C70 18.6 34 17.6 2 19 L.6 15.2 2 11.4 .4 8 Z" /></svg>`;

function Person({ data, week, prev, person, onEdit }) {
  const e = m.entry(data, week.id, person.id);
  const goals = m.activeGoals(data, person.id, week.date);
  const text = (field, label) => html`<${Field} label=${`${person.name}: ${label}`} value=${e[field]}
    onSave=${(v) => store.save('entries', `${week.id}|${person.id}`, { weekId: week.id, personId: person.id, [field]: v })} />`;
  return html`<section aria-label=${person.name}>
    <div class="motto"><b>Motto:</b>${text('motto', 'motto')}</div>
    ${prev && html`<${LastWeek} ...${{ data, week, prev, person }} />`}
    <h3>Notes</h3>${text('lookingBack', 'notes')}
    <${LongerGoals} ...${{ data, week, person, goals, onEdit }} />
    <${ThisWeek} ...${{ data, week, person, goals }} />
    <h3>Coming up</h3>${text('comingUp', 'coming up')}
  </section>`;
}

function CheckIn({ data, route, onEdit }) {
  const [date, who] = route.split('/');
  const all = m.weeks(data);
  const everyone = m.people(data);
  const week = all.find((w) => w.id === date) || all.at(-1);
  if (!everyone.length) return shared
    ? html`<p>No one here yet. Each person needs a row in the Sheet's “people” tab, with an id, name and order.</p>`
    : html`<p>No check-ins here yet. <a href="?sample">See a sample</a></p>`;
  const start = week?.id !== m.today() && html`<button type="button" onClick=${() => startWeek(data)}>New check-in</button>`;
  if (!week) return start;
  const { prev } = m.neighbors(data, week.id);
  const turn = Math.max(0, everyone.findIndex((p) => p.id === who));
  const person = everyone[turn];
  const next = everyone[turn + 1];
  return html`
    <div class="date">
      <select aria-label="Check-in" value=${week.id} onChange=${(e) => go(e.target.value, person.id)}>
        ${[...all].reverse().map((w) => html`<option key=${w.id} value=${w.id}>${m.fmt(w.date, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })}</option>`)}
      </select>${start}
    </div>
    <nav class="people" aria-label="People">
      ${everyone.map((p, i) => html`<button key=${p.id} type="button" class=${`ink-${i % 4}`} aria-current=${p === person ? 'true' : undefined} onClick=${() => go(week.id, p.id)}>
        ${p === person && html`<${Highlight} />`}${p.name}</button>`)}
    </nav>
    <${Person} key=${week.id + person.id} ...${{ data, week, prev, person, onEdit }} />
    ${next && html`<p class="next"><button type="button" onClick=${() => { go(week.id, next.id); scrollTo(0, 0); }}>Next: ${next.name}</button></p>`}`;
}

// ---- goals over time ----

function Timeline({ data, onEdit }) {
  const [closed, setClosed] = useState(false);
  const now = m.today();
  const isOpen = (g) => (g.status || 'open') === 'open';
  const all = data.goals.filter((g) => !g.deleted);
  const goals = all.filter((g) => closed || isOpen(g));
  if (!all.length) return html`<p>No longer goals yet. Add them on the check-in page.</p>`;
  const from = goals.reduce((a, g) => (g.start < a ? g.start : a), now);
  const to = goals.reduce((a, g) => (g.end > a ? g.end : a), m.addDays(now, 28));
  const span = m.daysBetween(from, to) + 1;
  const x = (iso) => (Math.max(0, Math.min(span, m.daysBetween(from, iso))) / span) * 100;
  const months = [];
  for (let d = from.slice(0, 7) + '-01'; d <= to; d = m.addDays(d, 32).slice(0, 7) + '-01') if (d >= from) months.push(d);
  return html`
    <div class="axis" aria-hidden="true"><div>${months.map((d) => html`<span key=${d} style=${`left:${x(d)}%`}>${m.fmt(d, { month: 'short' })}</span>`)}</div></div>
    ${m.people(data).map((p) => {
      const mine = goals.filter((g) => g.personId === p.id).sort((a, b) => (a.end < b.end ? -1 : 1));
      return mine.length > 0 && html`<section key=${p.id}><h2>${p.name}</h2>
        ${mine.map((g) => {
          const latest = m.progressAsOf(data, g.id, '9999');
          const byWeek = Object.groupBy(data.objectives.filter((o) => !o.deleted && o.goalId === g.id), (o) => o.weekId);
          const deepest = Math.max(1, ...Object.values(byWeek).map((l) => l.length));
          return html`<div key=${g.id} class="row">
            <div><button type="button" class="plain" onClick=${() => onEdit(g)}>${g.title}</button>
              <p class="aside">${latest?.percent ?? 0}%, ${isOpen(g) ? `by ${m.fmt(g.end)}` : g.status === 'done' ? 'finished' : 'let go'}</p></div>
            <div class="track" style=${`height:${20 + deepest * 20}px`}>
              <i class="span" style=${`left:${x(g.start)}%;width:${x(m.addDays(g.end, 1)) - x(g.start)}%`}></i>
              <i class="now" style=${`left:${x(now)}%`}></i>
              ${Object.entries(byWeek).map(([w, list]) => html`<div key=${w} class="stack" style=${`left:${x(w)}%`}>
                ${list.map((o) => { const t = `${m.fmt(w)}: ${o.text} (${m.scoreName(o.score).toLowerCase()})`; return html`<span key=${o.id} role="img" aria-label=${t} title=${t}><${Box} score=${o.score} /></span>`; })}</div>`)}
            </div></div>`;
        })}</section>`;
    })}
    ${all.some((g) => !isOpen(g)) && html`<label class="aside"><input type="checkbox" checked=${closed} onChange=${(e) => setClosed(e.target.checked)} /> show finished</label>`}`;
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
  const onGoals = route === 'goals';
  return html`
    <header>
      <nav><a href="#/" aria-current=${onGoals ? undefined : 'page'}>Check-in</a> <a href="#/goals" aria-current=${onGoals ? 'page' : undefined}>Longer goals</a></nav>
      <${SyncStatus} status=${status} />
    </header>
    <main>
      <${CopyToSheet} data=${data} />
      ${!waiting && (onGoals ? html`<${Timeline} data=${data} onEdit=${setEditing} />` : html`<${CheckIn} data=${data} route=${route} onEdit=${setEditing} />`)}
    </main>
    ${editing && html`<${GoalDialog} key=${editing.id} goal=${editing} onClose=${() => setEditing(null)} />`}`;
}

const root = document.getElementById('app');
root.textContent = '';
render(html`<${App} />`, root);
