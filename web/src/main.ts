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

/* The database lives in a worker. */
const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
const waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
let calls = 0;
let broken = '';
const fail = (message: string) => {
  broken = message;
  for (const w of waiting.values()) w.reject(new Error(message));
  waiting.clear();
};
worker.onmessage = ({ data }) => {
  if (data.ready) return;
  if (data.failed) return fail(`The database could not start in this browser. ${data.failed}`);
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
  if (batch) {
    example = false;
    return compare(chosen);
  }
  files = chosen;
  render();
  document.querySelector<HTMLElement>(files.internal && files.administrator ? '#compare' : `[data-side=${side}] input`)?.focus();
}

async function compare(next: Partial<Record<Side, LedgerFile>>) {
  if (busy || !next.internal || !next.administrator) return;
  busy = true;
  error = '';
  say('Comparing the two books.');
  render();
  try {
    const result = await ask<Batch>('compare', next, batch?.id ?? null);
    before = batch ? { gap: total(batch, 'internal') - total(batch, 'administrator') } : null;
    files = next;
    batch = result;
    view = 'review';
    open = null;
    shown = PAGE;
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
  example = true;
  void compare({ internal: encode('demo-internal.csv', demoInternal), administrator: encode('demo-administrator.csv', demoAdministrator) });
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
  const leaf = (side: Side, hint: string) => droppable(h('div', { class: 'leaf drop' },
    h('b', {}, TITLE[side]), h('p', {}, hint),
    files[side] && h('span', { class: 'name' }, `✓ ${files[side].name}`),
    picker(side, files[side] ? 'Choose another' : 'Choose CSV', TITLE[side])), side);
  return [
    h('section', { class: 'intro' },
      h('h1', { tabindex: -1 }, 'Two books. One fund. Find where they disagree.'),
      h('p', {}, 'A fund keeps its own record of every payment, and so does its administrator. FundFlow compares the two and traces each difference back to the original row.'),
      h('div', { class: 'actions' }, h('button', { class: 'main', disabled: busy, onclick: tryExample }, busy ? 'Comparing…' : 'Try the example'),
        h('span', { class: 'empty' }, 'Three made-up funds, 22 payments, 8 problems to solve.'))),
    h('h2', {}, 'Or compare your own'),
    h('div', { class: 'book drops', style: 'margin-top:14px' },
      leaf('internal', 'fund_id, reference, trade_date, event, currency, amount'),
      h('div', { class: 'spine' }, h('span', { class: 'empty' }, 'compared with')),
      leaf('administrator', 'Transaction, Portfolio, EffectiveDate, Activity, Value, CCY')),
    h('div', { class: 'actions' },
      h('button', { id: 'compare', disabled: busy || !files.internal || !files.administrator, onclick: () => void compare(files) }, 'Compare'),
      h('span', { class: 'empty' }, 'Use made-up or non-confidential data. Refreshing the page clears everything.')),
  ];
}

function changes(b: Batch) {
  if (!b.changes) return null;
  const n = (kind: string) => b.changes!.filter(c => c.change === kind).length;
  const now = total(b, 'internal') - total(b, 'administrator');
  const closed = b.changes.filter(c => c.change === 'closed').map(c => c.reference);
  const parts = [n('changed') && `${n('changed')} changed`, n('new') && `${n('new')} new`, `${n('open')} still the same`].filter(Boolean).join(', ');
  return h('p', { class: 'changes' },
    h('b', {}, `${count(closed.length, 'problem')} closed`), closed.length ? ` (${closed.slice(0, 5).join(', ')}${closed.length > 5 ? '…' : ''})` : '', `, ${parts}. `,
    before && before.gap !== now && `The gap went from ${money(before.gap, true)} to ${money(now, true)}.`);
}

function results(b: Batch) {
  const c = counts(b);
  const [i, a] = [total(b, 'internal'), total(b, 'administrator')];
  const leaf = (side: Side, sum: bigint) => droppable(h('div', { class: 'leaf' }, h('small', {}, TITLE[side]), h('b', { class: 'num' }, money(sum)),
    h('small', {}, b.files[side]), picker(side, 'Replace file', TITLE[side])), side);
  const tab = (id: View, name: string, n: number) => h('button', { 'aria-pressed': String(view === id), onclick: () => { view = id; open = null; shown = PAGE; render(); document.querySelector<HTMLElement>(`nav [aria-pressed=true]`)?.focus(); } }, `${name} ${n.toLocaleString('en-US')}`);
  const fixed = files.administrator?.name === 'demo-administrator-corrected.csv';
  return [
    h('section', { class: 'intro', style: 'padding-top:16px' },
      h('h1', { tabindex: -1 }, c.review ? `${count(c.review, 'payment needs', 'payments need')} a look` : c.resolved || c.aside ? 'Everything has been reviewed' : 'The books agree'),
      example && h('p', {}, 'Example data. These funds and payments are made up.')),
    h('div', { class: 'book total' }, leaf('internal', i),
      h('div', { class: `spine${i === a ? ' even' : ''}` }, h('small', {}, 'Gap'), h('b', { class: 'num' }, money(i - a, true)), h('small', {}, 'net cash')), leaf('administrator', a)),
    changes(b),
    h('div', { class: 'actions' },
      example && !fixed && h('button', { class: 'main', disabled: busy, onclick: () => void compare({ ...files, administrator: encode('demo-administrator-corrected.csv', demoCorrected) }) }, 'Load the administrator’s corrected file'),
      h('button', { onclick: () => download(b) }, 'Download results'),
      h('button', { onclick: restart }, 'Start over')),
    h('nav', { 'aria-label': 'Results' }, tab('review', 'Needs review', c.review), tab('resolved', 'Resolved', c.resolved), tab('matched', 'Matched', c.matched), tab('aside', 'Set aside', c.aside)),
    view === 'aside' ? asideList(b) : itemList(b),
  ];
}

const EMPTY: Record<View, string> = {
  review: 'Nothing left to review.', resolved: 'Nothing resolved yet. Open a payment, add a note and mark it resolved.',
  matched: 'No payments matched.', aside: 'Every row could be read.',
};

function itemList(b: Batch) {
  const items = b.items.filter(i => (view === 'matched' ? i.status === 'matched' : i.status !== 'matched' && i.resolved === (view === 'resolved')));
  if (view === 'review') items.sort((x, y) => { const [p, q] = [gap(x), gap(y)].map(n => (n < 0n ? -n : n)) as [bigint, bigint]; return p < q ? 1 : p > q ? -1 : 0; });
  if (!items.length) return h('div', { class: 'list' }, h('p', { class: 'none-left' }, EMPTY[view]));
  return h('div', {},
    h('ul', { class: 'list' }, ...items.slice(0, shown).map(i => row(b, i))),
    items.length > shown && h('div', { class: 'actions' }, h('button', { onclick: () => { shown += PAGE; render(); } }, `Show more (${(items.length - shown).toLocaleString('en-US')} left)`)));
}

function row(b: Batch, i: Item) {
  const id = key(i);
  const isOpen = open === id;
  const side = (s: Side) => {
    const at = s === 'internal' ? i.internal_lines : i.administrator_lines;
    return h('span', {}, h('span', { class: 'sr' }, `${TITLE[s]}: `),
      at.length ? h('span', { class: 'amount num' }, money(BigInt(i[s]))) : h('span', { class: 'none' }, i.status === 'other side set aside' ? 'Couldn’t be read' : 'No record'),
      at.length > 0 && h('small', {}, lines(at)));
  };
  const delta = gap(i);
  const li = h('li', {},
    h('button', { class: 'row', 'aria-expanded': String(isOpen), 'data-key': id, onclick: () => { open = isOpen ? null : id; render(); focusRow(id); } },
      side('internal'),
      h('span', { class: 'spine' }, h('span', { class: 'mono' }, i.reference),
        h('span', { class: i.status === 'matched' || i.resolved ? 'done' : delta ? 'delta num' : 'even' }, i.status === 'matched' ? 'Matched' : i.resolved ? 'Resolved' : delta ? money(delta, true) : 'No cash gap'),
        i.status !== 'matched' && h('small', {}, label(i.status))),
      side('administrator')));
  if (isOpen) {
    const slot = h('div', { class: 'detail' }, h('p', {}, 'Loading…'));
    li.append(slot);
    ask<SourceRow[]>('rows', b.id, i.fund_key, i.reference_key).then(rows => slot.replaceChildren(...detail(b, i, rows)), e => slot.replaceChildren(h('p', { class: 'error' }, (e as Error).message)));
  }
  return li;
}
const focusRow = (id: string) => document.querySelector<HTMLElement>(`[data-key=${CSS.escape(id)}]`)?.focus();

function detail(b: Batch, i: Item, rows: SourceRow[]) {
  const good = rows.filter(r => !r.problems.length);
  const differs = (field: 'effective' | 'event' | 'cents', r: SourceRow) => {
    if (i.status === 'matched' || i.status === 'split payment') return false;
    const other = good.filter(o => o.side !== r.side);
    const size = (v: string | null) => (field === 'cents' ? v?.replace('-', '') : v);
    return other.length > 0 && !other.some(o => size(o[field]) === size(r[field]));
  };
  const record = (r: SourceRow) => {
    const pair = (name: string, value: string, off = false) => [h('dt', {}, name), h('dd', { class: off ? 'off' : 'num' }, value)];
    const cents = r.cents === null ? null : BigInt(r.cents);
    return h('div', { class: `record${r.problems.length ? ' bad' : ''}` },
      h('h3', {}, r.problems.length ? `Set aside: ${r.problems.join(', ')}` : r.event === 'CALL' ? 'Capital call' : 'Distribution', h('span', {}, `Line ${r.line}`)),
      h('dl', {}, ...pair('Fund', r.fund ?? 'Missing'),
        ...pair('Date', r.effective ? new Date(`${r.effective}T00:00:00Z`).toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' }) : 'Unreadable', !r.problems.length && differs('effective', r)),
        ...pair('Direction', r.event === 'CALL' ? 'Money in' : r.event ? 'Money out' : 'Unreadable', !r.problems.length && differs('event', r)),
        ...pair('Amount', cents === null ? 'Unreadable' : money(cents < 0n ? -cents : cents), r.problems.length ? cents === null : differs('cents', r))),
      h('div', { class: 'raw mono' }, h('span', { class: 'sr' }, 'Original row: '), r.fields.join(' | ')));
  };
  const column = (side: Side) => {
    const own = rows.filter(r => r.side === side);
    return h('div', {}, h('h4', {}, TITLE[side]), ...(own.length ? own.slice(0, 20).map(record) : [h('div', { class: 'record' }, h('p', { class: 'empty' }, 'No row with this reference.'))]), own.length > 20 && h('p', {}, `And ${own.length - 20} more rows.`));
  };
  const parts: HTMLElement[] = [h('div', {}, ...explain(i, rows).map(t => h('p', {}, t))), h('div', { class: 'pair' }, ...SIDES.map(column))];
  if (i.status === 'matched') return parts;
  if (i.resolved) {
    parts.push(h('div', { class: 'resolution' }, h('b', {}, 'Resolved'), h('p', {}, i.note ?? '')),
      h('div', {}, h('button', { onclick: () => void review(b, i, 'reopened', '') }, 'Reopen')));
    return parts;
  }
  const note = h('textarea', { maxlength: 1000, required: true });
  const problem = h('p', { class: 'error', hidden: true, role: 'alert' }, 'Add a short note first, so the next person knows why.');
  parts.push(h('form', { class: 'detail', style: 'padding:0;border:0;gap:10px', novalidate: true, onsubmit: (e: Event) => {
    e.preventDefault();
    if (!note.value.trim()) { problem.hidden = false; note.focus(); return; }
    void review(b, i, 'resolved', note.value);
  } }, h('label', { class: 'note' }, 'What did you find?', note), problem, h('div', {}, h('button', { class: 'main' }, 'Mark resolved'))));
  return parts;
}

async function review(b: Batch, i: Item, action: 'resolved' | 'reopened', note: string) {
  try {
    await ask('review', b.id, i.fund_key, i.reference_key, action, note);
    const next = await ask<Batch>('read', b.id, null);
    batch = { ...next, changes: b.changes };
    open = null;
    say(`${i.reference} ${action}. ${count(counts(batch).review, 'result needs', 'results need')} review.`);
  } catch (e) {
    error = (e as Error).message;
  }
  render();
  (document.querySelector<HTMLElement>('.list .row') ?? document.querySelector<HTMLElement>('nav [aria-pressed=true]'))?.focus({ preventScroll: true });
}

function asideList(b: Batch) {
  if (!b.setAside.length) return h('div', { class: 'list' }, h('p', { class: 'none-left' }, EMPTY.aside));
  return h('div', {}, h('p', { style: 'margin-bottom:12px' }, 'These rows couldn’t be read, so they aren’t in the totals. Fix them in the file and replace it above.'),
    h('ul', { class: 'list' }, ...b.setAside.slice(0, shown).map(s => h('li', { class: 'aside' },
      h('h3', {}, `${TITLE[s.side]}, line ${s.line}: ${s.problems.join(', ')}`),
      h('ul', {}, ...s.fields.map((f, n) => h('li', {}, h('span', {}, `${s.header[n]?.trim() || `column ${n + 1}`}: `), f.trim() || 'blank')))))),
    b.setAside.length > shown && h('div', { class: 'actions' }, h('button', { onclick: () => { shown += PAGE; render(); } }, `Show more (${b.setAside.length - shown} left)`)));
}

function download(b: Batch) {
  const url = URL.createObjectURL(new Blob(['\ufeff', toCsv(b)], { type: 'text/csv' }));
  h('a', { href: url, download: 'fundflow-results.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function render() {
  app.setAttribute('aria-busy', String(busy));
  const main = batch ? results(batch) : start();
  app.replaceChildren(...[error && h('p', { class: 'error', tabindex: -1 }, error), ...main].filter((n): n is HTMLElement => !!n));
}
// A file dropped outside a page would otherwise replace the app.
for (const type of ['dragover', 'drop']) addEventListener(type, e => e.preventDefault());
render();
