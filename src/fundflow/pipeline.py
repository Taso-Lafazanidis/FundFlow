"""Compare two complete USD snapshots.

Python only splits the CSV and moves data. Every cleaning and matching rule is in sql/,
with $1 placeholders, so another PostgreSQL client can run the same files.
"""
import csv
import hashlib
import io

import psycopg

from .local import ROOT

RULES = 2


def run(conn, name, *args):
    return psycopg.RawCursor(conn).execute((ROOT / "sql" / f"{name}.sql").read_text(), args)


def split(side, payload):
    """Yield (first line number, fields). Only a file that isn't readable CSV fails here."""
    try:
        text = payload.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError(f"{side}: save this file as UTF-8 CSV") from exc
    if "\0" in text:
        raise ValueError(f"{side}: this is not a text CSV file")
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    line = 1
    try:
        for fields in reader:
            if any(f.strip() for f in fields):
                yield line, fields
            line = reader.line_num + 1
    except csv.Error as exc:
        raise ValueError(f"{side} line {line}: {exc}") from exc


def load(conn, side, path):
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    row = conn.execute("SELECT id FROM source_file WHERE side=%s AND digest=%s", (side,digest)).fetchone()
    if not row:
        row = conn.execute("""INSERT INTO source_file(side,filename,digest,payload)
                           VALUES (%s,%s,%s,%s) RETURNING id""", (side,path.name,digest,raw)).fetchone()
    sid = row[0]
    if not conn.execute("SELECT 1 FROM raw_row WHERE source_id=%s LIMIT 1", (sid,)).fetchone():
        with conn.cursor().copy("COPY raw_row FROM STDIN") as stream:
            for line, fields in split(side, raw):
                stream.write_row((sid,line,fields))
    if not conn.execute("SELECT 1 FROM ledger_row WHERE source_id=%s AND rules=%s LIMIT 1", (sid,RULES)).fetchone():
        missing = [name for name, in run(conn, "missing_columns", sid)]
        if missing:
            raise ValueError(f"{side}: missing column {', '.join(missing)}")
        run(conn, "clean", sid, RULES)
        total, usable = conn.execute("""SELECT count(*), count(*) FILTER (WHERE problems='{}')
            FROM ledger_row WHERE source_id=%s AND rules=%s""", (sid,RULES)).fetchone()
        if not total:
            raise ValueError(f"{side}: empty ledger")
        if not usable:
            line, problems = conn.execute("""SELECT line,problems FROM ledger_row
                WHERE source_id=%s AND rules=%s ORDER BY line LIMIT 1""", (sid,RULES)).fetchone()
            raise ValueError(f"{side}: no usable rows. Line {line}: {', '.join(problems)}")
        conn.execute("ANALYZE raw_row, ledger_row")
    return sid


def report(conn, batch):
    found = conn.execute("SELECT rules FROM batch WHERE id=%s", (batch,)).fetchone()
    if not found:
        raise ValueError(f"No batch {batch}")
    if found[0] < 2:
        raise ValueError(f"Batch {batch} used older rules. Compare its files again for a new report")
    failure = run(conn, "check", batch).fetchone()
    if failure:
        raise RuntimeError(f"Batch {batch}: {failure[0]}")
    sources = conn.execute("""SELECT s.side,s.filename,s.digest
        FROM batch b JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
        WHERE b.id=%s ORDER BY s.side DESC""", (batch,)).fetchall()
    results = conn.execute("""SELECT fund,reference,status,internal_cents,administrator_cents,
        internal_lines,administrator_lines FROM comparison
        WHERE batch_id=%s ORDER BY fund_key,reference_key""", (batch,)).fetchall()
    aside = conn.execute("""SELECT s.side,l.line,l.problems,r.fields
        FROM batch b JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
        JOIN ledger_row l ON l.source_id=s.id AND l.rules=b.rules
        JOIN raw_row r ON r.source_id=l.source_id AND r.line=l.line
        WHERE b.id=%s AND l.problems<>'{}' ORDER BY s.side DESC,l.line""", (batch,)).fetchall()
    return dict(
        batch=batch,
        sources=[dict(side=s,file=n,sha256=d) for s,n,d in sources],
        results=[dict(fund=f,reference=ref,status=status,internal=int(i),administrator=int(a),
                      delta=int(i-a),internal_lines=il,administrator_lines=al)
                 for f,ref,status,i,a,il,al in results],
        set_aside=[dict(side=s,line=n,problems=p,fields=f) for s,n,p,f in aside])


def reconcile(conn, internal, administrator):
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(460701)")
        ids = (load(conn,"internal",internal),load(conn,"administrator",administrator),RULES)
        prev = conn.execute("""SELECT id FROM batch WHERE
            (internal_id,administrator_id,rules)=(%s,%s,%s)""",ids).fetchone()
        if prev:
            return report(conn,prev[0]),False
        batch = conn.execute("""INSERT INTO batch(internal_id,administrator_id,rules)
            VALUES (%s,%s,%s) RETURNING id""",ids).fetchone()[0]
        run(conn, "reconcile", batch)
        conn.execute("ANALYZE comparison")
        return report(conn,batch),True
