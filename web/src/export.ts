import type { Batch } from './engine';
import { gap } from './explain';

// Spreadsheets run cells that start with these as formulas.
const cell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d+\.\d\d$/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
const amount = (cents: bigint) => `${cents < 0n ? '-' : ''}${(cents < 0n ? -cents : cents) / 100n}.${((cents < 0n ? -cents : cents) % 100n).toString().padStart(2, '0')}`;

export function toCsv(batch: Batch): string {
  const rows = [['fund', 'reference', 'result', 'internal_usd', 'administrator_usd', 'difference_usd', 'internal_lines', 'administrator_lines', 'reviewed', 'note']];
  for (const i of batch.items) {
    rows.push([i.fund, i.reference, i.status, amount(BigInt(i.internal)), amount(BigInt(i.administrator)), amount(gap(i)),
      i.internal_lines.join(' '), i.administrator_lines.join(' '), i.resolved ? 'yes' : '', i.resolved ? i.note ?? '' : '']);
  }
  for (const s of batch.setAside) {
    const line = String(s.line);
    rows.push(['', '', `set aside: ${s.problems.join(', ')}`, '', '', '', s.side === 'internal' ? line : '', s.side === 'administrator' ? line : '', '', s.fields.join(' | ')]);
  }
  return rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
