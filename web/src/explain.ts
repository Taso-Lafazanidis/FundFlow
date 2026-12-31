import type { Item, SourceRow } from './engine';

export function money(cents: bigint, sign = false): string {
  const size = cents < 0n ? -cents : cents;
  const dollars = (size / 100n).toString().replace(/\B(?=(\d{3})+$)/g, ',');
  const mark = cents < 0n ? '−' : sign && cents > 0n ? '+' : '';
  return `${mark}$${dollars}.${(size % 100n).toString().padStart(2, '0')}`;
}
const LABEL: Record<string, string> = {
  'amount mismatch': 'Different amounts', 'type mismatch': 'Opposite directions', 'date mismatch': 'Different dates',
  'internal only': 'Only in your book', 'administrator only': 'Only in theirs', 'split payment': 'Paid in parts',
  duplicate: 'Entered twice?', 'several rows share this reference': 'Unclear match', 'other side set aside': 'Unreadable partner',
};
/** A short label for the list. The database keeps the precise wording. */
export const label = (status: string) => status.split(' + ').map((s, n) => (n ? (LABEL[s] ?? s).toLowerCase() : LABEL[s] ?? s)).join(', ');
export const gap = (item: Item) => BigInt(item.internal) - BigInt(item.administrator);
const abs = (n: bigint) => (n < 0n ? -n : n);
const digits = (n: bigint) => [...abs(n).toString()].sort().join('');
const plain = (n: number) => (n === 2 ? 'twice' : `${n} times`);

/** Say in plain words what is wrong and what to look at. Hints are phrased as possibilities. */
export function explain(item: Item, rows: SourceRow[]): string[] {
  const [i, a] = [BigInt(item.internal), BigInt(item.administrator)];
  const good = rows.filter(r => !r.problems.length);
  const of = (side: string) => good.filter(r => r.side === side);
  const [left, right] = [of('internal'), of('administrator')];
  const lines: string[] = [];
  for (const status of item.status.split(' + ')) {
    if (status === 'matched') lines.push('Both books agree on the amount, direction and date.');
    if (status === 'amount mismatch') {
      lines.push(`The amounts are ${money(abs(abs(i) - abs(a)))} apart.`);
      if (digits(i) === digits(a)) lines.push('Both amounts use the same digits in a different order, so this could be a typing mistake.');
    }
    if (status === 'type mismatch') lines.push('One book recorded money coming in and the other recorded it going out, so the real gap is both amounts added together.');
    if (status === 'date mismatch') {
      const days = Math.abs(Date.parse(left[0]!.effective!) - Date.parse(right[0]!.effective!)) / 86_400_000;
      lines.push(`The dates are ${days} ${days === 1 ? 'day' : 'days'} apart.`);
    }
    if (status === 'internal only') lines.push('The administrator has no record of this. It may be late, or filed under another reference.');
    if (status === 'administrator only') lines.push('Your own book has no record of this. It may be missing, or filed under another reference.');
    if (status === 'split payment') lines.push(`One book has a single payment. The other has ${Math.max(left.length, right.length)} parts that add up to the same total.`);
    if (status === 'duplicate') {
      for (const [name, side] of [['Your own book', left], ['The administrator', right]] as const) {
        const seen = new Map<string, number>();
        for (const r of side) {
          const key = `${r.effective}|${r.event}|${r.cents}`;
          seen.set(key, (seen.get(key) ?? 0) + 1);
        }
        const most = Math.max(0, ...seen.values());
        if (most > 1) lines.push(`${name} has the same transaction ${plain(most)}. Check whether it was entered again by mistake.`);
      }
    }
    if (status === 'several rows share this reference') lines.push('More than one row uses this reference and the totals don’t line up, so nothing was paired automatically.');
    if (status === 'other side set aside') lines.push('The matching row was found but couldn’t be read. Fix that row and this will likely pair up.');
  }
  return lines;
}
