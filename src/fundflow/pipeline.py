"""Milestone 1: validated, complete USD snapshots, not incremental feeds."""
import csv
import hashlib
import io
import re
from datetime import datetime

from .local import ROOT

RULES = 1
HEADERS = {
    "internal": "fund_id,reference,trade_date,event,currency,amount".split(","),
    "administrator": "Transaction,Portfolio,EffectiveDate,Activity,Value,CCY".split(","),
}


def parse(side, payload):
    reader = csv.reader(io.StringIO(payload.decode("utf-8-sig"), newline=""), strict=True)
    if next(reader, None) != HEADERS[side]:
        raise ValueError(f"{side}: expected header {','.join(HEADERS[side])}")
    for row in reader:
        try:
            if len(row) != 6 or any("\n" in v or "\r" in v for v in row):
                raise ValueError("expected six single-line fields")
            fields = [v.strip() for v in row]
            if side == "internal":
                fund, ref, date, event, currency, amount = fields
                fmt = "%Y-%m-%d"
            else:
                ref, fund, date, kind, amount, currency = fields
                fmt = "%m/%d/%Y"
                event = {"Capital Call":"CALL", "Distribution":"DISTRIBUTION"}.get(kind)
            if not all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", v) for v in (fund,ref)):
                raise ValueError("missing or invalid fund/reference")
            if currency != "USD" or event not in ("CALL","DISTRIBUTION"):
                raise ValueError("expected USD and a known activity")
            if not re.fullmatch(r"[0-9]{1,16}(?:[.][0-9]{1,2})?", amount):
                raise ValueError("expected positive USD amount with at most two decimals")
            dollars, _, fraction = amount.partition(".")
            cents = int(dollars)*100 + int(fraction.ljust(2,"0"))
            if not cents:
                raise ValueError("zero amount")
            yield reader.line_num, fund, ref, datetime.strptime(date, fmt).date(), event, cents
        except ValueError as exc:
            raise ValueError(f"{side} line {reader.line_num}: {exc}") from exc
    if reader.line_num < 2:
        raise ValueError(f"{side}: empty ledger")


def load(conn, side, path):
    raw = path.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    prior = conn.execute("SELECT id FROM source_file WHERE side=%s AND digest=%s",
                         (side,digest)).fetchone()
    if prior:
        return prior[0]
    sid = conn.execute("""INSERT INTO source_file(side,filename,digest,payload)
                       VALUES (%s,%s,%s,%s) RETURNING id""",
                       (side,path.name,digest,raw)).fetchone()[0]
    with conn.cursor().copy("COPY cash_flow FROM STDIN") as stream:
        for row in parse(side,raw):
            stream.write_row((sid,*row))
    return sid


def report(conn, batch):
    sources = conn.execute("""SELECT s.side,s.filename,s.digest,s.id
        FROM batch b JOIN source_file s ON s.id IN (b.internal_id,b.administrator_id)
        WHERE b.id=%s ORDER BY s.side DESC""",(batch,)).fetchall()
    if not sources:
        raise ValueError(f"No batch {batch}")
    rows = conn.execute("""SELECT fund,reference,status,internal_cents::text,
        administrator_cents::text,internal_lines,administrator_lines
        FROM result WHERE batch_id=%s ORDER BY fund,reference""",(batch,)).fetchall()
    records = []
    for fund,ref,status,left,right,il,al in rows:
        records.append(dict(fund=fund,reference=ref,status=status,internal=int(left),
                            administrator=int(right),delta=int(left)-int(right),
                            internal_lines=il,administrator_lines=al))
    # Verify exact provenance, not just net balances (offsetting errors can hide).
    for side,_,_,sid in sources:
        facts = conn.execute("SELECT line,fund,reference,cents FROM cash_flow WHERE source_id=%s",(sid,))
        original = {line:(fund,ref,cents) for line,fund,ref,cents in facts}
        for r in records:
            subtotal = 0
            for line in r[side+"_lines"]:
                fund,ref,cents = original.pop(line)
                if (fund,ref)!=(r["fund"],r["reference"]):
                    raise RuntimeError("Wrong source group")
                subtotal += cents
            if r[side]!=subtotal:
                raise RuntimeError("Amounts do not tie out")
        if original:
            raise RuntimeError("Unaccounted source rows")
    return dict(batch=batch,sources=[dict(side=s,file=n,sha256=d) for s,n,d,_ in sources],
                results=records)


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
        conn.execute((ROOT/"sql/reconcile.sql").read_text(),(batch,))
        return report(conn,batch),True
