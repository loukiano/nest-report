// Just enough of the Google Sheets API to test against, held in memory.
const col = (c) => c.charCodeAt(0) - 65;

export function fakeSheet() {
  const tabs = { Sheet1: [] };
  let calls = 0;
  const range = (r) => { const [t, a1] = r.split('!'); return { rows: tabs[t], a1 }; };
  const read = (r) => {
    const { rows, a1 } = range(r);
    if (!rows) throw new Error(`Unable to parse range: ${r}`);
    if (a1 === '1:1') return rows.slice(0, 1);
    const [from, to] = a1.split(':').map(col);
    return rows.map((row) => row.slice(from, to + 1));
  };
  const write = ({ range: r, values }) => {
    const { rows, a1 } = range(r);
    const [, c, n] = a1.match(/^([A-Z])(\d+)$/);
    values.forEach((vals, i) => vals.forEach((v, j) => {
      const row = (rows[Number(n) - 1 + i] ||= []);
      while (row.length < col(c) + j) row.push('');
      row[col(c) + j] = v;
    }));
  };
  const handle = (url, body) => {
    calls++;
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname.replace(/^\/v4\/spreadsheets\/[^/:]+/, ''));
    if (path === ':batchUpdate') { body.requests.forEach((q) => { tabs[q.addSheet.properties.title] = []; }); return {}; }
    if (path === '/values:batchGet') return { valueRanges: u.searchParams.getAll('ranges').map((r) => ({ values: structuredClone(read(r)) })) };
    if (path === '/values:batchUpdate') { body.data.forEach(write); return {}; }
    const append = path.match(/^\/values\/(\w+)!A1:append$/);
    if (append) { tabs[append[1]].push(...body.values); return {}; }
    if (path === '') return { sheets: Object.keys(tabs).map((title) => ({ properties: { title } })) };
    throw new Error(`Fake Sheet does not handle ${path}`);
  };
  return {
    tabs, handle,
    get calls() { return calls; },
    fetch: async (url, init = {}) => new Response(JSON.stringify(handle(url, init.body && JSON.parse(init.body)))),
  };
}
