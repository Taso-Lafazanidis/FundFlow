import argparse
import csv
import json
import hashlib
import os
import subprocess
from html import escape
from pathlib import Path

import psycopg

from .local import database, ROOT
from .pipeline import report, reconcile

def money(cents):
    value = abs(cents)
    return ("−" if cents < 0 else "") + f"${value//100:,}.{value%100:02}"

def publish(data, demo):
    folder = ROOT/"reports"
    folder.mkdir(exist_ok=True)
    prefix = folder / ("batch-" + str(data["batch"]))
    records = data["results"]
    totals = [sum(r[key] for r in records) for key in ("internal","administrator","delta")]
    exceptions = sum(r["status"]!="matched" for r in records)
    label = "Synthetic example" if demo else "Local ledger comparison"
    print(f"FundFlow   /   {label}   /   Batch {data['batch']}")
    body = []
    for r in records:
        values = [r["fund"], r["reference"],r["status"]]
        for side in ("internal","administrator"):
            lines = r[side+"_lines"]
            values.append(money(r[side])+" · L"+", ".join(map(str,lines)) if lines else "—")
        values.append(money(r["delta"]))
        print("  |  ".join(values))
        body.append("<tr>"+"".join("<td>"+escape(x)+"</td>" for x in values)+"</tr>")
    print(f"{len(records)-exceptions} matched, {exceptions} exceptions. Gross USD totals:", *map(money,totals))
    sources = "".join(f"<p>{s['side']} · {escape(s['file'])}<br><code>{s['sha256']}</code></p>" for s in data["sources"])
    html = f"""<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>FundFlow · Batch {data['batch']}</title>
<style>
body{{background:#f5f6f3;color:#172d28;max-width:960px;margin:6vh auto;padding:20px;font:16px/1.55 system-ui}}
h1{{letter-spacing:-.04em;font-size:clamp(28px,5vw,48px);margin:.4em 0}}
strong{{color:#176053}}section{{overflow:auto;background:white;border-radius:12px;margin-top:25px}}
table{{border-collapse:collapse;width:100%;white-space:nowrap;font-variant-numeric:tabular-nums}}
td,th{{padding:15px;text-align:left;border-bottom:1px solid #dde3de}}th{{background:#193d34;color:white}}
td:nth-child(3){{text-transform:capitalize}}td:last-child{{font-weight:600}}
code{{overflow-wrap:anywhere}}summary{{cursor:pointer}}details,p{{font-size:14px}}
</style>
<strong>FundFlow &nbsp; / &nbsp; {label} &nbsp; / &nbsp; Batch {data['batch']}</strong>
<h1>{money(totals[2])} gross difference</h1>
Internal {money(totals[0])} &nbsp; · &nbsp; Administrator {money(totals[1])} &nbsp; · &nbsp;
{len(records)-exceptions} matched &nbsp; · &nbsp; {exceptions} exception groups
<section><table><thead><tr><th>Fund<th>Ref<th>Result<th>Internal<th>Administrator<th>Difference</tr></thead>
<tbody>{''.join(body)}</tbody></table></section>
<p>USD · Internal minus administrator. L identifies original CSV lines including the header. Duplicate rows remain in the totals for review. Cash calls and distributions are positive gross amounts, not net cash flow.</p>
<details><summary>Source files and SHA-256 fingerprints</summary>{sources}</details></html>"""
    for suffix,content in [(".json",json.dumps(data,indent=2)),(".html",html)]:
        tmp=prefix.with_suffix(suffix+".tmp")
        tmp.write_text(content,encoding="utf-8")
        tmp.replace(prefix.with_suffix(suffix))
    print(prefix.with_suffix(".html"))

def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser(description="Reconcile two complete USD snapshots.")
    commands=parser.add_subparsers(dest="action",required=True)
    commands.add_parser("demo")
    ingest=commands.add_parser("reconcile")
    ingest.add_argument("internal",type=Path)
    ingest.add_argument("administrator",type=Path)
    commands.add_parser("report").add_argument("batch",type=int)
    args=parser.parse_args()
    fixtures=ROOT/"tests/fixtures"
    with database(ROOT/".local") as conn:
        if args.action=="report":
            data=report(conn,args.batch)
        else:
            files=(fixtures/"internal.csv",fixtures/"administrator.csv") if args.action=="demo" else (args.internal,args.administrator)
            data,new=reconcile(conn,*files)
            print("Created batch" if new else "Reused batch")
        fixture_hashes=[hashlib.sha256((fixtures/(side+".csv")).read_bytes()).hexdigest()
                        for side in ("internal","administrator")]
        synthetic=fixture_hashes==[source["sha256"] for source in data["sources"]]
        publish(data,synthetic)

if __name__=="__main__":
    try:
        main()
    except (ValueError,OSError,csv.Error,psycopg.Error,subprocess.CalledProcessError) as exc:
        raise SystemExit(f"FundFlow failed: {exc}") from exc
