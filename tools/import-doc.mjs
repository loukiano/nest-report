// Turns the old Google Doc into data/local.json (which git ignores).
//   File > Download > Markdown (.md), then:  npm run import -- path/to/file.md
// Reads the "Motto / Goals / Notes" format used since July 2026; older entries are skipped.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { emptyData } from '../src/model.js';

const DATE = /(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\s+([A-Z][a-z]{2})[a-z]*\s+(\d{1,2}),\s+(\d{4})/;
const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';
const FIRST = '2026-07-01';

const plain = (s) => s
  .replace(/<comment_(start|end)[^>]*>/g, '')
  .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1 ($2)')
  .replace(/\\([\\!<>~*_[\]&#+.=\-()`^])/g, '\u0001$1') // protect escaped characters
  .replace(/(?<!\u0001)(\*+|~~)/g, '')
  .replace(/\u0001/g, '')
  .replace(/~~/g, '') // the Drive export doubles up strikethrough marks
  .replace(/\s+/g, ' ')
  .trim();

const motto = (s) => {
  const t = plain(s);
  if (/^[“"]?[”"]?$/.test(t)) return '';
  return (t.match(/[“"]/g) || []).length === 1 && /^[“"].*[”"]$/.test(t) ? t.slice(1, -1).trim() : t;
};

export function importDoc(markdown) {
  const data = emptyData();
  const skipped = [];
  const stamp = new Date().toISOString();
  let week = null, person = null, section = null, item = null, order = 0;

  const entry = () => data.entries.find((e) => e.id === `${week}|${person}`);
  for (const raw of markdown.split(/^#\s+Template/m)[0].split('\n')) {
    const line = raw.replace(/<comment_(start|end)[^>]*>/g, '');
    const d = line.match(DATE);
    if (d && /^(##|\*\*)|\*\*\s*$/.test(line.trim())) {
      const month = String(MONTHS.indexOf(d[1]) / 3 + 1).padStart(2, '0');
      const date = `${d[3]}-${month}-${d[2].padStart(2, '0')}`;
      person = section = item = null;
      if (date < FIRST) { week = null; skipped.push(date); continue; }
      week = date;
      data.weeks.push({ id: date, date, updatedAt: stamp });
      continue;
    }
    if (!week) continue;
    const h = line.match(/^###\s+(.*)/);
    if (h) {
      const name = plain(h[1]);
      person = name.toLowerCase();
      if (!data.people.some((p) => p.id === person)) {
        data.people.push({ id: person, name, order: data.people.length + 1, updatedAt: stamp });
      }
      data.entries.push({ id: `${week}|${person}`, weekId: week, personId: person, motto: '', lookingBack: '', comingUp: '', updatedAt: stamp });
      section = item = null;
      continue;
    }
    if (!person) continue;
    const m = line.replace(/\*/g, '').match(/^\s*Motto:\s*(.*)$/);
    if (m) { entry().motto = motto(m[1]); continue; }
    if (/^\*\*\s*Goals/.test(line)) { section = 'goals'; order = 0; item = null; continue; }
    if (/^(\*\*\s*)?Notes/.test(line)) { section = 'notes'; item = null; continue; }
    const b = line.match(/^(\s*)[-*]\s+(.*)$/);
    if (!b || !section) continue;
    const nested = b[1].length > 3;
    const text = plain(b[2]);
    if (!text) continue;
    if (section === 'notes') {
      const e = entry();
      e.lookingBack += (e.lookingBack ? '\n' : '') + (nested ? '    ' : '') + '- ' + text;
    } else if (nested && item) {
      item.text += `\n- ${text}`;
    } else {
      // The doc only recorded a result when someone crossed a goal out.
      const done = /^~~.*~~$/.test(b[2].trim());
      item = { id: `${week}-${person}-${++order}`, weekId: week, personId: person, goalId: '', text, score: done ? 1 : '', note: '', carriedFrom: '', order, updatedAt: stamp };
      data.objectives.push(item);
    }
  }
  return { data, skipped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: npm run import -- path/to/status.md'); process.exit(1); }
  const { data, skipped } = importDoc(readFileSync(file, 'utf8'));
  const out = new URL('../data/local.json', import.meta.url);
  writeFileSync(out, JSON.stringify(data, null, 1));
  console.log(`${data.weeks.length} check-ins, ${data.objectives.length} weekly goals, ${data.people.length} people -> data/local.json`);
  if (skipped.length) console.log(`Skipped (older format): ${skipped.join(', ')}`);
}
