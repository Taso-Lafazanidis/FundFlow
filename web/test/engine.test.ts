import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Engine, type Item } from '../src/engine';
import { split } from '../src/csv';
import { explain, gap, money } from '../src/explain';
import { toCsv } from '../src/export';
import cases from '../../tests/fixtures/csv_cases.json';
import expected from '../../tests/fixtures/expected.json';

const file = (path: string) => ({ name: path.split('/').pop()!, bytes: new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url))) });
const text = (body: string) => ({ name: 'x.csv', bytes: new TextEncoder().encode(body) });
const IN = 'fund_id,reference,trade_date,event,currency,amount\n';
const AD = 'Transaction,Portfolio,EffectiveDate,Activity,Value,CCY\n';
const demo = { internal: file('examples/demo-internal.csv'), administrator: file('examples/demo-administrator.csv') };
const corrected = { ...demo, administrator: file('examples/demo-administrator-corrected.csv') };

let engine: Engine;
beforeAll(async () => { engine = await Engine.start(); }, 30_000);
afterAll(() => engine.close());

test.each(cases)('splits CSV like Python: $name', c => {
  const run = () => split('internal', new TextEncoder().encode(c.text));
  if (c.error) expect(run).toThrow();
  else expect(run()).toEqual(c.rows);
});

test('gives the same answer as the Python version', async () => {
  const b = await engine.compare({ internal: file('tests/fixtures/internal.csv'), administrator: file('tests/fixtures/administrator.csv') }, null);
  expect(b.items.map(i => [i.reference, i.status, Number(gap(i)), i.internal_lines, i.administrator_lines])).toEqual(expected.groups);
});

const find = (items: Item[], ref: string) => items.find(i => i.reference_key === ref)!;

test('demo: review, correct, and see what closed', async () => {
  const first = await engine.compare(demo, null);
  expect(first.items.filter(i => i.status !== 'matched')).toHaveLength(8);
  expect(first.setAside.map(s => s.problems)).toEqual([['unreadable amount'], ['missing reference']]);
  for (const ref of ['LF-3002', 'BW-1002']) {
    const i = find(first.items, ref);
    await engine.review(first.id, i.fund_key, i.reference_key, 'resolved', ' Checked with the administrator. ');
  }
  const again = await engine.compare(demo, first.id);
  expect(again.id).toBe(first.id);
  expect(again.changes).toBeNull();
  expect(find(again.items, 'LF-3002')).toMatchObject({ resolved: true, note: 'Checked with the administrator.' });

  const second = await engine.compare(corrected, first.id);
  expect(second.changes!.filter(c => c.change === 'closed').map(c => c.reference)).toEqual(['BW-1002', 'LF-3099', 'SF-2002']);
  expect(second.changes!.filter(c => c.change === 'open')).toHaveLength(5);
  // Same facts keep the decision. A result that changed does not inherit it.
  expect(find(second.items, 'LF-3002').resolved).toBe(true);
  expect(find(second.items, 'BW-1002')).toMatchObject({ status: 'matched', resolved: false, note: null });

  const i = find(second.items, 'LF-3002');
  await engine.review(second.id, i.fund_key, i.reference_key, 'reopened', '');
  expect(find((await engine.read(second.id, null)).items, 'LF-3002').resolved).toBe(false);
  expect(find((await engine.read(first.id, null)).items, 'LF-3002').resolved).toBe(true);
});

test('a resolution needs a note', async () => {
  const b = await engine.compare(demo, null);
  const i = find(b.items, 'LF-3006');
  await expect(engine.review(b.id, i.fund_key, i.reference_key, 'resolved', '  ')).rejects.toThrow();
});

test('shows the unreadable partner row', async () => {
  const b = await engine.compare(demo, null);
  const i = find(b.items, 'SF-2007');
  const rows = await engine.rows(b.id, i.fund_key, i.reference_key);
  expect(rows.map(r => [r.side, r.problems])).toEqual([['internal', ['unreadable amount']], ['administrator', []]]);
  expect(rows[0]!.fields).toContain('1,40,000.00');
});

test('explains each kind of problem', async () => {
  const b = await engine.compare(demo, null);
  const say = async (ref: string) => {
    const i = find(b.items, ref);
    return explain(i, await engine.rows(b.id, i.fund_key, i.reference_key)).join(' ');
  };
  expect(await say('BW-1002')).toMatch(/\$1,800\.00 apart.*same digits/);
  expect(await say('SF-2002')).toMatch(/coming in/);
  expect(await say('LF-3002')).toMatch(/1 day apart/);
  expect(await say('BW-1004')).toMatch(/2 parts/);
  expect(await say('SF-2005')).toMatch(/Your own book has the same transaction twice/);
  for (const i of b.items) expect(await say(i.reference_key), i.status).not.toBe('');
});

test.each([
  ['missing column', { internal: text('a,b\n1,2\n') }, /internal: missing column amount, currency/],
  ['no rows', { internal: text(IN) }, /empty ledger/],
  ['nothing usable', { internal: text(IN + 'F,A,x,CALL,USD,1\n') }, /Line 2: unreadable date/],
  ['not text', { internal: { name: 'x', bytes: new Uint8Array([0xff, 0xfe]) } }, /UTF-8/],
])('unusable file leaves nothing behind: %s', async (_, bad, message) => {
  await expect(engine.compare({ ...demo, ...bad }, null)).rejects.toThrow(message);
  expect((await engine.compare(demo, null)).items.length).toBeGreaterThan(0);
});

test('large amounts stay exact', async () => {
  const b = await engine.compare({
    internal: text(IN + 'F,A,2026-12-01,CALL,USD,999999999999999.99\n'), administrator: text(AD + 'A,F,12/01/2026,Capital Call,999999999999999.98,USD\n'),
  }, null);
  expect(money(gap(b.items[0]!), true)).toBe('+$0.01');
  expect(money(BigInt(b.items[0]!.internal))).toBe('$999,999,999,999,999.99');
});

test('export keeps notes and disarms formulas', async () => {
  const b = await engine.compare({
    internal: text(IN + '"=HYPERLINK(""x"")",A,2026-12-01,DISTRIBUTION,USD,5\n'), administrator: text(AD + 'B,F,12/01/2026,Capital Call,1,USD\n'),
  }, null);
  const csv = toCsv(b);
  expect(csv).toContain(`"'=HYPERLINK(""x"")",A,internal only,-5.00,0.00,-5.00,2,,,`);
});

test('5,000 rows a side', async () => {
  const n = 5000;
  const started = performance.now();
  const b = await engine.compare({
    internal: text(IN + Array.from({ length: n }, (_, k) => `F,R${k},2026-12-01,CALL,USD,${k + 1}\n`).join('')),
    administrator: text(AD + Array.from({ length: n }, (_, k) => `R${k},F,12/01/2026,Capital Call,${k % 50 ? k + 1 : 7},USD\n`).join('')),
  }, null);
  expect(b.items).toHaveLength(n);
  expect(performance.now() - started).toBeLessThan(15_000);
}, 20_000);
