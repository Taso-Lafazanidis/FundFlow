import { PGlite } from '@electric-sql/pglite';
import { split } from './csv';
import schema from '../../sql/schema.sql?raw';
import missingColumns from '../../sql/missing_columns.sql?raw';
import clean from '../../sql/clean.sql?raw';
import reconcile from '../../sql/reconcile.sql?raw';
import check from '../../sql/check.sql?raw';
import itemsSql from '../../sql/items.sql?raw';
import rowsSql from '../../sql/rows.sql?raw';
import setAsideSql from '../../sql/set_aside.sql?raw';
import changesSql from '../../sql/changes.sql?raw';

export type Side = 'internal' | 'administrator';
export interface LedgerFile { name: string; bytes: Uint8Array }
export interface Item {
  fund_key: string; reference_key: string; fund: string; reference: string; status: string;
  internal: string; administrator: string; internal_lines: number[]; administrator_lines: number[];
  resolved: boolean; note: string | null;
}
export interface SourceRow {
  side: Side; line: number; fields: string[]; fund: string | null; reference: string | null;
  effective: string | null; event: string | null; cents: string | null; problems: string[];
}
export interface SetAside { side: Side; line: number; problems: string[]; fields: string[]; header: string[] }
export interface Change { fund: string; reference: string; change: 'closed' | 'new' | 'open' | 'changed' }
export interface Batch {
  id: number; files: Record<Side, string>; items: Item[]; setAside: SetAside[]; changes: Change[] | null;
}

const RULES = 2; // keep equal to RULES in src/fundflow/pipeline.py
const SIDES: Side[] = ['internal', 'administrator'];
type Query = Pick<PGlite, 'query'>;

/** The same comparison as the Python version, using the same SQL files. */
export class Engine {
  private constructor(private db: PGlite) {}

  static async start(): Promise<Engine> {
    const db = await PGlite.create();
    await db.exec(schema);
    return new Engine(db);
  }

  close() { return this.db.close(); }

  /** Compare two files. Nothing is kept if either one is unusable. */
  async compare(files: Record<Side, LedgerFile>, previous: number | null): Promise<Batch> {
    const id = await this.db.transaction(async tx => {
      const ids: number[] = [];
      for (const side of SIDES) ids.push(await this.load(tx, side, files[side]));
      const found = await tx.query<{ id: number }>(
        'SELECT id FROM batch WHERE (internal_id,administrator_id,rules) = ($1,$2,$3)', [...ids, RULES]);
      if (found.rows[0]) return found.rows[0].id;
      const made = await tx.query<{ id: number }>(
        'INSERT INTO batch(internal_id,administrator_id,rules) VALUES ($1,$2,$3) RETURNING id', [...ids, RULES]);
      const batch = made.rows[0]!.id;
      await tx.query(reconcile, [batch]);
      const failure = await tx.query<{ failure: string }>(check, [batch]);
      if (failure.rows[0]) throw new Error(`The result failed its own check: ${failure.rows[0].failure}`);
      return batch;
    });
    return this.read(id, previous === id ? null : previous);
  }

  async read(id: number, previous: number | null): Promise<Batch> {
    const names = await this.db.query<{ side: Side; filename: string }>(
      `SELECT s.side, s.filename FROM batch b JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
       WHERE b.id = $1`, [id]);
    return {
      id,
      files: Object.fromEntries(names.rows.map(r => [r.side, r.filename])) as Record<Side, string>,
      items: (await this.db.query<Item>(itemsSql, [id])).rows,
      setAside: (await this.db.query<SetAside>(setAsideSql, [id])).rows,
      changes: previous === null ? null : (await this.db.query<Change>(changesSql, [previous, id])).rows,
    };
  }

  async rows(batch: number, fund: string, reference: string): Promise<SourceRow[]> {
    return (await this.db.query<SourceRow>(rowsSql, [batch, fund, reference])).rows;
  }

  async review(batch: number, fund: string, reference: string, action: 'resolved' | 'reopened', note: string) {
    await this.db.query(
      `INSERT INTO review_event(batch_id,fund_key,reference_key,action,note) VALUES ($1,$2,$3,$4,$5)`,
      [batch, fund, reference, action, note.trim()]);
  }

  private async load(tx: Query, side: Side, file: LedgerFile): Promise<number> {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', file.bytes as BufferSource));
    const digest = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    const prior = await tx.query<{ id: number }>('SELECT id FROM source_file WHERE side=$1 AND digest=$2', [side, digest]);
    if (prior.rows[0]) return prior.rows[0].id;

    const lines = split(side, file.bytes);
    const made = await tx.query<{ id: number }>(
      'INSERT INTO source_file(side,filename,digest,payload) VALUES ($1,$2,$3,$4) RETURNING id',
      [side, file.name, digest, file.bytes]);
    const id = made.rows[0]!.id;
    await tx.query(
      `INSERT INTO raw_row
       SELECT $1, (r->>0)::int, ARRAY(SELECT v FROM jsonb_array_elements_text(r->1) WITH ORDINALITY t(v,n) ORDER BY n)
       FROM jsonb_array_elements($2::jsonb) r`, [id, JSON.stringify(lines)]);
    const missing = await tx.query<{ header: string }>(missingColumns, [id]);
    if (missing.rows.length) throw new Error(`${side}: missing column ${missing.rows.map(r => r.header).join(', ')}`);
    await tx.query(clean, [id, RULES]);
    const count = await tx.query<{ total: number; usable: number }>(
      `SELECT count(*)::int AS total, (count(*) FILTER (WHERE problems='{}'))::int AS usable
       FROM ledger_row WHERE source_id=$1 AND rules=$2`, [id, RULES]);
    const { total, usable } = count.rows[0]!;
    if (!total) throw new Error(`${side}: empty ledger`);
    if (!usable) {
      const bad = await tx.query<{ line: number; problems: string[] }>(
        'SELECT line,problems FROM ledger_row WHERE source_id=$1 AND rules=$2 ORDER BY line LIMIT 1', [id, RULES]);
      throw new Error(`${side}: no usable rows. Line ${bad.rows[0]!.line}: ${bad.rows[0]!.problems.join(', ')}`);
    }
    return id;
  }
}
