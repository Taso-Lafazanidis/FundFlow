import type { Batch, Item, LedgerFile, Side, SourceRow } from './engine';
import { explain, gap, label, money } from './explain';
import { toCsv } from './export';
import demoInternal from '../../examples/demo-internal.csv?raw';
import demoAdministrator from '../../examples/demo-administrator.csv?raw';
import demoCorrected from '../../examples/demo-administrator-corrected.csv?raw';

type Child = Node | string | null | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value as EventListener);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  node.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return node;
}
const ICON = { check: 'M3 8.5l3.2 3.2L13 4.8', alert: 'M8 5v3.6M8 11.2v.1M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8z' };
function icon(name: keyof typeof ICON) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', ICON[name]);
  svg.append(path);
  return svg;
}

/* The database lives in a worker. */
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
let calls = 0;
let broken = '';
let ready = false;
const fail = (message: string) => {
  broken = message;
  for (const w of waiting.values()) w.reject(new Error(message));
  waiting.clear();
};
worker.onmessage = ({ data }) => {
  if (data.ready) { ready = true; return; }
  if (data.failed) return fail(/fetch|network|load/i.test(data.failed) ? 'The database didn’t download. Check your connection, then reload the page.' : `The database could not start in this browser. ${data.failed}`);
  const w = waiting.get(data.id);
  waiting.delete(data.id);
  if ('error' in data) w?.reject(new Error(data.error));
  else w?.resolve(data.value);
};
worker.onerror = () => fail('The database could not start in this browser. Try a current version of Chrome, Firefox or Safari.');
function ask<T>(method: string, ...args: unknown[]): Promise<T> {
  if (broken) return Promise.reject(new Error(broken));
  return new Promise((resolve, reject) => {
    waiting.set(++calls, { resolve: resolve as (v: unknown) => void, reject });
    worker.postMessage({ id: calls, method, args });
  });
}

type View = 'review' | 'resolved' | 'matched' | 'aside';
const SIDES: Side[] = ['internal', 'administrator'];
const TITLE: Record<Side, string> = { internal: 'Your book', administrator: 'Administrator’s book' };
const MAX_BYTES = 10_000_000;
const PAGE = 100;

const app = document.querySelector<HTMLElement>('#app')!;
const live = document.querySelector<HTMLElement>('#live')!;
let files: Partial<Record<Side, LedgerFile>> = {};
let batch: Batch | null = null;
let view: View = 'review';
let open: string | null = null;
let shown = PAGE;
let example = false;
let busy = false;
let error = '';
let before: { gap: bigint } | null = null;
// With enough room, the open payment sits beside the list. Otherwise it opens under its row.
const wide = matchMedia('(min-width:1080px)');

const key = (i: Item) => JSON.stringify([i.fund_key, i.reference_key]);
const total = (b: Batch, side: Side) => b.items.reduce((sum, i) => sum + BigInt(i[side]), 0n);
const encode = (name: string, text: string): LedgerFile => ({ name, bytes: new TextEncoder().encode(text) });
const say = (text: string) => { live.textContent = text; };
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const lines = (n: number[]) => (n.length ? `Line${n.length > 1 ? 's' : ''} ${n.slice(0, 6).join(', ')}${n.length > 6 ? '…' : ''}` : '');
const friendly = (message: string) => message.replace(/^(internal|administrator)( line \d+)?: /, (_, s: Side, at = '') => `${TITLE[s]}${at}: `);

async function take(side: Side, list: FileList | null | undefined) {
  const file = list?.[0];
  if (!file || busy) return;
  error = '';
  if (file.size > MAX_BYTES) {
    error = `${file.name} is over 10 MB. This version is meant for smaller files.`;
    return render();
  }
  const chosen = { ...files, [side]: { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) } };
  if (batch) return compare(chosen);
  files = chosen;
  render();
  document.querySelector<HTMLElement>(files.internal && files.administrator ? '#compare' : `[data-side=${side}] input`)?.focus();
}

async function compare(next: Partial<Record<Side, LedgerFile>>, isExample = false) {
  if (busy || !next.internal || !next.administrator) return;
  busy = true;
  error = '';
  say('Comparing the two books.');
  render();
  if (!batch) document.querySelector<HTMLElement>('h1')?.focus();
  try {
    const result = await ask<Batch>('compare', next, batch?.id ?? null);
    before = batch ? { gap: total(batch, 'internal') - total(batch, 'administrator') } : null;
    files = next;
    batch = result;
    example = isExample;
    show('review');
    say(`${count(counts(result).review, 'result needs', 'results need')} review.`);
  } catch (e) {
    error = friendly((e as Error).message);
    say(error);
  }
  busy = false;
  render();
  document.querySelector<HTMLElement>(error ? '.error' : 'h1')?.focus();
}

function tryExample() {
  void compare({ internal: encode('demo-internal.csv', demoInternal), administrator: encode('demo-administrator.csv', demoAdministrator) }, true);
}

function restart() {
  files = {};
  batch = null;
  before = null;
  example = false;
  error = '';
  render();
  document.querySelector<HTMLElement>('h1')?.focus();
}

const counts = (b: Batch) => ({
  review: b.items.filter(i => i.status !== 'matched' && !i.resolved).length,
  resolved: b.items.filter(i => i.status !== 'matched' && i.resolved).length,
  matched: b.items.filter(i => i.status === 'matched').length,
  aside: b.setAside.length,
});

function picker(side: Side, text: string, name: string) {
  return h('label', { class: 'file' }, text, h('span', { class: 'sr' }, ` for ${name}`),
    h('input', { type: 'file', accept: '.csv,text/csv', disabled: busy, onchange: (e: Event) => void take(side, (e.target as HTMLInputElement).files) }));
}

function droppable<T extends HTMLElement>(node: T, side: Side): T {
  node.dataset.side = side;
  node.addEventListener('dragover', e => { e.preventDefault(); node.classList.add('over'); });
  node.addEventListener('dragleave', () => node.classList.remove('over'));
  node.addEventListener('drop', e => { e.preventDefault(); node.classList.remove('over'); void take(side, e.dataTransfer?.files); });
  return node;
}

function start() {
  const leaf = (side: Side, whose: string, columns: string) => droppable(h('div', { class: 'drop' },
    h('div', {}, h('h3', {}, TITLE[side]), h('p', {}, whose),
      files[side] ? h('p', { class: 'name' }, icon('check'), h('span', {}, files[side].name)) : h('p', { class: 'mono' }, h('span', { class: 'sr' }, 'Columns: '), columns)),
    picker(side, files[side] ? 'Choose another' : 'Choose CSV', TITLE[side])), side);
  return h('div', { class: 'start' },
    h('section', { class: 'intro' },
      h('h1', { tabindex: -1 }, 'Two books. One fund. Find where they disagree.'),
      h('p', {}, 'A fund keeps its own record of every payment, and so does its administrator. FundFlow compares the two and traces each difference back to the original row.'),
      h('div', { class: 'actions' }, h('button', { class: 'main', onclick: tryExample }, 'Try the example'),
        h('small', {}, 'Three made-up funds, 22 payments, 8 problems to solve.'))),
    h('section', { class: 'own' },
      h('h2', {}, 'Or compare your own'),
      h('div', { class: 'drops' },
        leaf('internal', 'Drop the fund’s own ledger here.', 'fund_id, reference, trade_date, event, currency, amount'),
        leaf('administrator', 'Drop the administrator’s ledger here.', 'Transaction, Portfolio, EffectiveDate, Activity, Value, CCY')),
      h('div', { class: 'actions' },
        h('button', { id: 'compare', disabled: !files.internal || !files.administrator, onclick: () => void compare(files) }, 'Compare'),
        h('small', {}, 'Use made-up or non-confidential data. Refreshing the page clears everything.'))));
}

function loading() {
  const blocks = (n: number) => Array.from({ length: n }, () => h('i'));
  return h('div', { class: 'results' },
    h('div', {}, h('h1', { tabindex: -1 }, 'Comparing the two books'),
      h('p', {}, ready ? 'Matching every payment.' : 'Starting the database. The first visit downloads it, which can take a few seconds.')),
    h('div', { class: 'results wait', 'aria-hidden': 'true' },
      h('div', { class: 'strip' }, ...blocks(3).map(i => h('div', {}, i))), h('div', { class: 'list' }, ...blocks(8))));
}

function changes(b: Batch) {
  if (!b.changes) return null;
  const n = (kind: string) => b.changes!.filter(c => c.change === kind).length;
  const now = total(b, 'internal') - total(b, 'administrator');
  const closed = b.changes.filter(c => c.change === 'closed').map(c => c.reference);
  const parts = [n('changed') && `${n('changed')} changed`, n('new') && `${n('new')} new`, `${n('open')} still the same`].filter(Boolean).join(', ');
  return h('div', { class: 'changes' }, icon('check'), h('span', {},
    h('b', {}, `${count(closed.length, 'problem')} closed`), closed.length ? ` (${closed.slice(0, 5).join(', ')}${closed.length > 5 ? '…' : ''})` : '', `, ${parts}. `,
    before && before.gap !== now && `The gap went from ${money(before.gap, true)} to ${money(now, true)}.`));
}

function results(b: Batch) {
  const c = counts(b);
  const [i, a] = [total(b, 'internal'), total(b, 'administrator')];
  const leaf = (side: Side, sum: bigint) => droppable(h('div', {}, h('small', {}, TITLE[side]), h('b', { class: 'num' }, money(sum)),
    h('small', {}, b.files[side]), picker(side, 'Replace file', TITLE[side])), side);
  const tab = (id: View, name: string, n: number) => h('button', { 'aria-pressed': String(view === id), onclick: () => { show(id); render(); document.querySelector<HTMLElement>('nav [aria-pressed=true]')?.focus(); } }, `${name} `, h('span', { class: 'num' }, n.toLocaleString('en-US')));
  const fixed = files.administrator?.name === 'demo-administrator-corrected.csv';
  return h('div', { class: 'results' },
    h('div', { class: 'head' },
      h('div', {},
        h('h1', { tabindex: -1 }, c.review ? `${count(c.review, 'payment needs', 'payments need')} a look` : c.resolved || c.aside ? 'Everything has been reviewed' : 'The books agree'),
        example && h('p', {}, 'Example data. These funds and payments are made up.')),
      h('div', { class: 'actions' },
        example && !fixed && h('button', { class: 'main', disabled: busy, onclick: () => void compare({ ...files, administrator: encode('demo-administrator-corrected.csv', demoCorrected) }, true) }, busy ? 'Comparing…' : 'Load the administrator’s corrected file'),
        h('button', { onclick: () => download(b) }, 'Download results'),
        h('button', { class: 'quiet', disabled: busy, onclick: restart }, 'Start over'))),
    h('div', { class: 'total' }, leaf('internal', i), leaf('administrator', a),
      h('div', { class: `gap${i === a ? ' even' : ''}` }, h('small', {}, 'Gap'), h('b', { class: 'num' }, money(i - a, true)), h('small', {}, i === a ? 'The totals agree' : i < a ? 'The administrator’s total is higher' : 'Your total is higher'))),
    changes(b),
    h('nav', { 'aria-label': 'Results' }, tab('review', 'Needs review', c.review), tab('resolved', 'Resolved', c.resolved), tab('matched', 'Matched', c.matched), tab('aside', 'Set aside', c.aside)),
    view === 'aside' ? asideList(b) : itemList(b));
}

const EMPTY: Record<View, string> = {
  review: 'Nothing left to review. Download the results to keep your notes.', resolved: 'Nothing resolved yet. Open a payment, add a note and mark it resolved.',
  matched: 'No payments matched.', aside: 'Every row could be read.',
};

function listed(b: Batch): Item[] {
  const items = b.items.filter(i => (view === 'matched' ? i.status === 'matched' : i.status !== 'matched' && i.resolved === (view === 'resolved')));
  if (view === 'review') items.sort((x, y) => { const [p, q] = [size(gap(x)), size(gap(y))]; return p < q ? 1 : p > q ? -1 : 0; });
  return items;
}
const size = (n: bigint) => (n < 0n ? -n : n);

/** Switch lists. Beside the list there is room to show a payment, so open the first one. */
function show(next: View, at = 0) {
  view = next;
  shown = PAGE;
  const items = batch && wide.matches && next !== 'aside' ? listed(batch) : [];
  const first = items[Math.min(at, items.length - 1)];
  open = first ? key(first) : null;
}

function itemList(b: Batch) {
  const items = listed(b);
  if (!items.length) return h('div', { class: 'list' }, h('p', { class: 'none-left' }, EMPTY[view]));
  const most = b.items.reduce((m, i) => (size(gap(i)) > m ? size(gap(i)) : m), 0n);
  const chosen = items.find(i => key(i) === open);
  const move = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    const rows = [...document.querySelectorAll<HTMLElement>('.row')];
    const next = step && rows[rows.indexOf(e.target as HTMLElement) + step];
    if (!next || !(e.target as HTMLElement).matches('.row')) return;
    e.preventDefault();
    if (wide.matches) next.click();
    else next.focus();
  };
  const list = h('div', {},
    h('div', { class: 'list' },
      h('div', { class: 'cols', 'aria-hidden': 'true' }, ...['Payment', TITLE.internal, 'Administrator', 'Gap'].map(t => h('span', {}, t))),
      h('ul', { onkeydown: move }, ...items.slice(0, shown).map(i => row(b, i, most, i === (chosen ?? items[0]))))),
    wide.matches && items.length > 1 && h('p', { class: 'foot' }, 'Use the up and down arrow keys to move between payments.'),
    items.length > shown && h('div', { class: 'more' }, h('button', { onclick: () => { shown += PAGE; render(); } }, `Show more (${(items.length - shown).toLocaleString('en-US')} left)`)));
  if (!wide.matches) return h('div', { class: 'work' }, list);
  return h('div', { class: 'work split' }, list, h('section', { class: 'pane', 'aria-label': 'Selected payment' },
    ...(chosen ? [paneHead(chosen), slot(b, chosen)] : [h('p', { class: 'none-left' }, 'Choose a payment to see both original rows.')])));
}

function paneHead(i: Item) {
  const delta = gap(i);
  return h('div', { class: 'pane-head' },
    h('h2', {}, i.status === 'matched' ? 'Matched' : label(i.status)),
    h('span', { class: `num${delta ? '' : ' even'}` }, delta ? money(delta, true) : 'No cash gap'),
    h('small', {}, h('span', { class: 'mono' }, i.reference), ` in ${i.fund}`));
}

/** The original rows arrive from the database a moment later. */
function slot(b: Batch, i: Item) {
  const node = h('div', { class: 'detail' }, h('p', { class: 'wait' }, 'Loading the original rows…'));
  ask<SourceRow[]>('rows', b.id, i.fund_key, i.reference_key).then(rows => node.replaceChildren(...detail(b, i, rows)), e => node.replaceChildren(problem((e as Error).message)));
  return node;
}

function row(b: Batch, i: Item, most: bigint, tabbable: boolean) {
  const id = key(i);
  const isOpen = open === id;
  const beside = wide.matches;
  const side = (s: Side) => {
    const at = s === 'internal' ? i.internal_lines : i.administrator_lines;
    return h('span', {}, h('small', { class: 'cap', 'aria-hidden': 'true' }, s === 'internal' ? TITLE[s] : 'Administrator'), h('span', {}, h('span', { class: 'sr' }, `${TITLE[s]}: `),
      at.length ? h('span', { class: 'num' }, money(BigInt(i[s]))) : h('span', { class: 'none' }, i.status === 'other side set aside' ? 'Couldn’t be read' : 'No record')),
      at.length > 0 && h('small', {}, lines(at)));
  };
  const delta = gap(i);
  const share = most ? Number(size(delta) * 1000n / most) / 1000 : 0;
  const bar = delta !== 0n && h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { class: delta < 0n ? 'less' : undefined, style: `--share:${share}` }));
  const choose = () => {
    open = isOpen && !beside ? null : id;
    render();
    focusRow(id);
  };
  const li = h('li', {},
    h('button', {
      class: 'row', 'data-key': id, onclick: choose,
      'aria-expanded': beside ? undefined : String(isOpen), 'aria-current': beside && isOpen ? 'true' : undefined,
      tabindex: beside && !tabbable ? -1 : undefined, // arrow keys move between rows, so Tab goes straight to the open payment
    },
      h('span', { class: 'what' }, h('span', {}, i.status === 'matched' ? i.fund : label(i.status)), h('span', { class: 'mono' }, i.reference)),
      side('internal'), side('administrator'),
      h('span', { class: 'gap' }, h('span', { class: i.status === 'matched' || i.resolved ? 'done' : delta ? 'delta num' : 'even' }, i.status === 'matched' ? 'Matched' : i.resolved ? 'Resolved' : delta ? money(delta, true) : 'No cash gap'), i.resolved ? null : bar)));
  if (isOpen && !beside) li.append(slot(b, i));
  return li;
}
const focusRow = (id: string) => document.querySelector<HTMLElement>(`[data-key=${CSS.escape(id)}]`)?.focus();
const problem = (text: string, props: Record<string, unknown> = {}) => h('div', { class: 'error', ...props }, icon('alert'), h('span', {}, text));

function detail(b: Batch, i: Item, rows: SourceRow[]) {
  const good = rows.filter(r => !r.problems.length);
  const differs = (field: 'effective' | 'event' | 'cents', r: SourceRow) => {
    if (i.status === 'matched' || i.status === 'split payment') return false;
    const other = good.filter(o => o.side !== r.side);
    const plain = (v: string | null) => (field === 'cents' ? v?.replace('-', '') : v);
    return other.length > 0 && !other.some(o => plain(o[field]) === plain(r[field]));
  };
  const cell = (value: string, off = false) => h('td', {}, off ? h('span', { class: 'off' }, value) : value);
  const record = (r: SourceRow) => {
    const cents = r.cents === null ? null : BigInt(r.cents);
    const bad = r.problems.length > 0;
    return h('tbody', { class: 'record' },
      bad && h('tr', {}, h('td', { colspan: 3, class: 'bad' }, `Set aside: ${r.problems.join(', ')}`)),
      h('tr', {},
        cell(r.effective ? new Date(`${r.effective}T00:00:00Z`).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' }) : 'Unreadable', bad ? !r.effective : differs('effective', r)),
        cell(r.event === 'CALL' ? 'Money in' : r.event ? 'Money out' : 'Unreadable', bad ? !r.event : differs('event', r)),
        cell(cents === null ? 'Unreadable' : money(size(cents)), bad ? cents === null : differs('cents', r))),
      h('tr', {}, h('td', { colspan: 3, class: 'raw mono' }, h('small', {}, `Line ${r.line}`), r.fields.join(' | '))));
  };
  const group = (side: Side) => {
    const own = rows.filter(r => r.side === side);
    const wideRow = (text: string) => h('tbody', {}, h('tr', {}, h('td', { colspan: 3, class: 'empty' }, text)));
    return [h('tbody', { class: 'side' }, h('tr', {}, h('th', { colspan: 3, scope: 'rowgroup' }, TITLE[side]))),
      ...(own.length ? own.slice(0, 20).map(record) : [wideRow('No row with this reference.')]),
      ...(own.length > 20 ? [wideRow(`And ${own.length - 20} more rows.`)] : [])];
  };
  const parts: HTMLElement[] = [h('div', { class: 'why' }, ...explain(i, rows).map(t => h('p', {}, t))),
    h('table', { class: 'rows' }, h('thead', {}, h('tr', {}, ...['Date', 'Direction', 'Amount'].map(t => h('th', { scope: 'col' }, t)))), ...SIDES.flatMap(group))];
  if (i.status === 'matched') return parts;
  if (i.resolved) {
    parts.push(h('div', { class: 'resolution' }, h('b', {}, icon('check'), 'Resolved'), h('p', {}, i.note ?? '')),
      h('div', {}, h('button', { onclick: () => void review(b, i, 'reopened', '') }, 'Reopen')));
    return parts;
  }
  const note = h('textarea', { maxlength: 1000, required: true });
  const missing = problem('Add a short note first, so the next person knows why.', { role: 'alert' });
  parts.push(h('form', { novalidate: true, onsubmit: (e: Event) => {
    e.preventDefault();
    if (!note.value.trim()) { note.parentElement!.after(missing); note.focus(); return; }
    void review(b, i, 'resolved', note.value);
  } }, h('label', { class: 'note' }, 'What did you find?', note), h('div', {}, h('button', { class: 'main' }, 'Mark resolved'))));
  return parts;
}

async function review(b: Batch, i: Item, action: 'resolved' | 'reopened', note: string) {
  const at = listed(b).findIndex(x => key(x) === key(i));
  try {
    await ask('review', b.id, i.fund_key, i.reference_key, action, note);
    const next = await ask<Batch>('read', b.id, null);
    batch = { ...next, changes: b.changes };
    show(view, at); // carry on with the payment that took its place
    say(`${i.reference} ${action}. ${count(counts(batch).review, 'result needs', 'results need')} review.`);
  } catch (e) {
    error = (e as Error).message;
  }
  render();
  const rows = document.querySelectorAll<HTMLElement>('.row');
  (rows[Math.min(at, rows.length - 1)] ?? document.querySelector<HTMLElement>('nav [aria-pressed=true]'))?.focus({ preventScroll: true });
}

function asideList(b: Batch) {
  if (!b.setAside.length) return h('div', { class: 'list' }, h('p', { class: 'none-left' }, EMPTY.aside));
  return h('div', {}, h('p', { class: 'lead' }, 'These rows couldn’t be read, so they aren’t in the totals. Fix them in the file and replace it above.'),
    h('ul', { class: 'list' }, ...b.setAside.slice(0, shown).map(s => h('li', { class: 'aside' },
      h('h3', {}, `${TITLE[s.side]}, line ${s.line}: ${s.problems.join(', ')}`),
      h('ul', {}, ...s.fields.map((f, n) => h('li', {}, h('span', {}, `${s.header[n]?.trim() || `column ${n + 1}`}: `), f.trim() || 'blank')))))),
    b.setAside.length > shown && h('div', { class: 'more' }, h('button', { onclick: () => { shown += PAGE; render(); } }, `Show more (${b.setAside.length - shown} left)`)));
}

function download(b: Batch) {
  const url = URL.createObjectURL(new Blob(['\ufeff', toCsv(b)], { type: 'text/csv' }));
  h('a', { href: url, download: 'fundflow-results.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function render() {
  app.setAttribute('aria-busy', String(busy));
  const alert = error && problem(error, { tabindex: -1 });
  const main = batch ? results(batch) : busy ? loading() : start();
  app.replaceChildren(...[broken && alert ? h('div', { class: 'broken' }, alert, h('button', { onclick: () => location.reload() }, 'Reload the page')) : alert, main].filter((n): n is HTMLDivElement => !!n));
}
wide.addEventListener('change', render);
document.querySelector<HTMLElement>('#theme')!.onclick = () => {
  const root = document.documentElement;
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try {
    // Matching the system again means following it again.
    if ((next === 'dark') === matchMedia('(prefers-color-scheme:dark)').matches) localStorage.removeItem('fundflow-theme');
    else localStorage.setItem('fundflow-theme', next);
  } catch { /* the theme still applies to this visit */ }
};
// A file dropped outside a page would otherwise replace the app.
for (const type of ['dragover', 'drop']) addEventListener(type, e => e.preventDefault());
render();
