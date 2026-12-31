import json
import pytest
from fundflow.local import ROOT,database
from fundflow.pipeline import reconcile,report,split

FIX=ROOT/"tests/fixtures"
LEFT=FIX/"internal.csv"
RIGHT=FIX/"administrator.csv"

@pytest.fixture(scope="module")
def db():
    # A short path avoids the macOS Unix socket length limit.
    from tempfile import TemporaryDirectory
    from pathlib import Path
    with TemporaryDirectory(dir="/tmp") as home, database(Path(home)) as conn:
        yield conn

def counts(db):
    return [db.execute(f"select count(*) from {table}").fetchone()[0]
            for table in ("source_file","raw_row","ledger_row","batch","comparison")]

def changed(path,folder,old,new):
    out=folder/path.name
    out.write_text(path.read_text().replace(old,new))
    return out

def test_acceptance(db):
    expected=json.loads((FIX/"expected.json").read_text())
    data,_=reconcile(db,LEFT,RIGHT)
    rows=data["results"]
    assert [sum(len(r[k+"_lines"]) for r in rows) for k in ["internal","administrator"]]==expected["counts"]
    assert [sum(r[k] for r in rows) for k in ["internal","administrator","delta"]]==expected["cents"]
    assert [[r[k] for k in ["reference","status","delta","internal_lines","administrator_lines"]]
            for r in rows]==expected["groups"]
    before=counts(db)
    assert reconcile(db,LEFT,RIGHT)==(data,False)
    assert counts(db)==before

def test_correction_retains_history(db,tmp_path):
    original,_=reconcile(db,LEFT,RIGHT)
    path=changed(RIGHT,tmp_path,"31500.00","32000.00")
    corrected,new=reconcile(db,LEFT,path)
    assert new and corrected["batch"]!=original["batch"]
    assert corrected["results"][1]["status"]=="matched"
    assert sum(r["delta"] for r in corrected["results"])==650000
    assert report(db,original["batch"])==original
    assert reconcile(db,LEFT,path)==(corrected,False)

@pytest.mark.parametrize("old,new",[
    ("Value","Total"), ("USD","EUR"), ("Capital Call","Transfer"), ("A,F001",'"A,F001'),
])
def test_bad_batch_rollback(db,tmp_path,old,new):
    before=counts(db)
    left=changed(LEFT,tmp_path,"15000.00","15000.01")
    with pytest.raises(ValueError):
        reconcile(db,left,changed(RIGHT,tmp_path,old,new))
    assert counts(db)==before

def test_duplicate_both_sides(db,tmp_path):
    path=tmp_path/"extra.csv"
    path.write_text(RIGHT.read_text()+RIGHT.read_text().splitlines(keepends=True)[3])
    group=reconcile(db,LEFT,path)[0]["results"][-1]
    assert group["status"]=="duplicate" and group["delta"]==0
    assert group["administrator_lines"]==[4,6]
    assert group["internal_lines"]==[5,6]

def test_fund_scope(db,tmp_path):
    path=changed(RIGHT,tmp_path,"A,F001","A,F002")
    rows=reconcile(db,LEFT,path)[0]["results"]
    assert [r["status"] for r in rows if r["reference"]=="A"]==["internal only","administrator only"]

def test_multiple_discrepancies(db,tmp_path):
    path=changed(RIGHT,tmp_path,"12/02/2026,Capital Call,31500.00","12/01/2026,Distribution,32000.01")
    b=reconcile(db,LEFT,path)[0]["results"][1]
    assert b["delta"]==3200000+3200001
    assert b["status"]=="amount mismatch + type mismatch + date mismatch"

def test_private_socket(db):
    assert db.execute("show listen_addresses").fetchone()==("",)

IN="fund_id,reference,trade_date,event,currency,amount\n"
AD="Transaction,Portfolio,EffectiveDate,Activity,Value,CCY\n"

def compare(db,folder,left,right,heads=(IN,AD)):
    paths=[folder/"left.csv",folder/"right.csv"]
    for path,head,body in zip(paths,heads,(left,right)):
        path.write_text(head+body,encoding="utf-8")
    data,_=reconcile(db,*paths)
    return data

def statuses(data):
    return [(r["status"],r["delta"]) for r in data["results"]]

def test_opposite_directions_show_the_real_cash_difference(db,tmp_path):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\n","A,F1,12/01/2026,Distribution,100,USD\n")
    assert statuses(data)==[("type mismatch",20000)]

@pytest.mark.parametrize("row,problem",[
    ("F1,,2026-12-02,CALL,USD,5","missing reference"),
    (",B,2026-12-02,CALL,USD,5","missing fund"),
    ("...,B,2026-12-02,CALL,USD,5","missing fund"),
    ("F1,B,,CALL,USD,5","missing date"),
    ("F1,B,2026-02-30,CALL,USD,5","unreadable date"),
    ("F1,B,02/30/2026,CALL,USD,5","unreadable date"),
    ("F1,B,20261202,CALL,USD,5","unreadable date"),
    ("F1,B,2026-12-02,Transfer,USD,5","unknown activity"),
    ("F1,B,2026-12-02,CALL,EUR,5","not in USD"),
    ("F1,B,2026-12-02,CALL,,5","missing currency"),
    ("F1,B,2026-12-02,CALL,USD,","missing amount"),
    ("F1,B,2026-12-02,CALL,USD,0.00","zero amount"),
    *[("F1,B,2026-12-02,CALL,USD,"+x,"unreadable amount") for x in
      ("-5","5.001","1e3",'"1,00"','"10,00.00"',"NaN","(5)","9999999999999999")],
    ("F1,B,2026-12-02,CALL,USD","has 5 columns, expected 6"),
    ("F1,B,2026-12-02,CALL,USD,1,000","has 7 columns, expected 6"),
])
def test_bad_row_is_set_aside_and_the_rest_continue(db,tmp_path,row,problem):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\n"+row+"\n","A,F1,12/01/2026,Capital Call,100,USD\n")
    assert statuses(data)==[("matched",0)]
    assert [(r["side"],r["line"],r["problems"]) for r in data["set_aside"]]==[("internal",3,[problem])]
    assert ",".join(data["set_aside"][0]["fields"])==row.replace('"','')

def test_every_problem_in_a_row_is_listed(db,tmp_path):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\nF1,,soon,CALL,EUR,free\n","A,F1,12/01/2026,Capital Call,100,USD\n")
    assert data["set_aside"][0]["problems"]==["missing reference","unreadable date","not in USD","unreadable amount"]

def test_partner_of_a_set_aside_row_is_not_called_missing(db,tmp_path):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\nF1,b,2026-12-01,CALL,USD,oops\n",
        "A,F1,12/01/2026,Capital Call,100,USD\nB,F1,12/01/2026,Capital Call,7,USD\nB,F2,12/01/2026,Capital Call,7,USD\n")
    assert statuses(data)==[("matched",0),("other side set aside",-700),("administrator only",-700)]

def test_set_aside_row_without_a_fund_may_belong_to_any(db,tmp_path):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\n,B,2026-12-01,CALL,USD,7\n",
        "A,F1,12/01/2026,Capital Call,100,USD\nB,F1,12/01/2026,Capital Call,7,USD\nC,F1,12/01/2026,Capital Call,7,USD\n")
    assert statuses(data)==[("matched",0),("other side set aside",-700),("administrator only",-700)]

def test_good_row_is_compared_even_if_a_repeat_was_set_aside(db,tmp_path):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\nF1,A,2026-12-01,CALL,USD,?\n","A,F1,12/01/2026,Capital Call,100,USD\n")
    assert statuses(data)==[("matched",0)] and len(data["set_aside"])==1

@pytest.mark.parametrize("fund,other",[
    ('"Harbor Fund IV, L.P."',"HARBOR FUND IV LP"), ("O'Neil  Partners","O’Neil Partners"),
    ("Müller Fund","Müller\u00a0Fund"), ("Fund-7","Fund 7"),
])
def test_fund_formatting_is_ignored(db,tmp_path,fund,other):
    data=compare(db,tmp_path,f"{fund},Inv-1,2026-12-01,CALL,USD,\"$1,000.00\"\n",f"INV-1,{other},12/1/2026,capital call,1000,usd\n")
    assert statuses(data)==[("matched",0)]
    assert data["results"][0]["fund"]==fund.strip('"').replace("  "," ")

@pytest.mark.parametrize("fund,other",[
    ("Harbor Fund IV","Harbor Fund V"), ("Fund 1.1","Fund 11"), ("Müller Fund","Möller Fund"),
    ("Harbor Fund IV LP","Harbor Fund IV"), ("A+ Fund","A Fund"), ("S&P Fund","SP Fund"),
])
def test_different_funds_stay_apart(db,tmp_path,fund,other):
    data=compare(db,tmp_path,f"{fund},A,2026-12-01,CALL,USD,1\n",f"A,{other},12/01/2026,Capital Call,1,USD\n")
    assert sorted(r["status"] for r in data["results"])==["administrator only","internal only"]

def test_reference_punctuation_matters(db,tmp_path):
    data=compare(db,tmp_path,"F1,1-23,2026-12-01,CALL,USD,1\n","12-3,F1,12/01/2026,Capital Call,1,USD\n")
    assert len(data["results"])==2

@pytest.mark.parametrize("parts,status,delta",[
    (["60","40"],"split payment",0), (["50","50"],"split payment",0), (["60","30"],"several rows share this reference",1000),
    (["100","100"],"duplicate",-10000),
])
def test_split_and_duplicate(db,tmp_path,parts,status,delta):
    data=compare(db,tmp_path,"F1,A,2026-12-01,CALL,USD,100\n","".join(f"A,F1,12/01/2026,Capital Call,{p},USD\n" for p in parts))
    assert statuses(data)==[(status,delta)]

def test_columns_may_move_and_blank_lines_are_skipped(db,tmp_path):
    data=compare(db,tmp_path,"note,100,USD,call,2026-12-01,A,F1\n,,,,,,\n\nx,oops,USD,CALL,2026-12-01,Z,F1\n",
        "A,F1,12/01/2026,Capital Call,100,USD\n",("Memo, AMOUNT ,currency,event,trade_date,reference,FUND_ID\n",AD))
    assert statuses(data)==[("matched",0)]
    assert data["set_aside"][0]["line"]==5

def test_multiline_field_keeps_its_first_line_number(db,tmp_path):
    data=compare(db,tmp_path,'"Harbor\nFund",A,2026-12-01,CALL,USD,1\nHarbor Fund,B,2026-12-01,CALL,USD,1\n',"A,Harbor Fund,12/01/2026,Capital Call,1,USD\n")
    assert [(r["status"],r["internal_lines"]) for r in data["results"]]==[("matched",[2]),("internal only",[4])]

@pytest.mark.parametrize("content,message",[
    (b"","missing column"), (IN.encode(),"empty ledger"), (b"\xff\xfe","UTF-8"), (IN.encode()+b"F1,\0","not a text"),
    (b"fund_id,reference,trade_date,event,amount\nF1,A,2026-12-01,CALL,1\n","missing column currency"),
    (IN.encode()+b"F1,A,x,CALL,USD,1\n","no usable rows. Line 2: unreadable date"),
])
def test_unusable_file_explains_itself(db,tmp_path,content,message):
    before=counts(db)
    path=tmp_path/"bad.csv"
    path.write_bytes(content)
    with pytest.raises(ValueError,match=message):
        reconcile(db,path,RIGHT)
    assert counts(db)==before

@pytest.mark.parametrize("damage",[
    "UPDATE comparison SET internal_lines='{2,2}' WHERE batch_id=%s AND reference='A'",
    "UPDATE comparison SET internal_cents=internal_cents+1 WHERE batch_id=%s AND reference='A'",
    "DELETE FROM comparison WHERE batch_id=%s AND reference='A'",
    "INSERT INTO raw_row SELECT internal_id,99,'{lost}' FROM batch WHERE id=%s",
    "UPDATE comparison SET internal_lines=CASE reference WHEN 'A' THEN '{3}' ELSE '{2}' END::int[] WHERE batch_id=%s AND reference IN ('A','B')",
])
def test_damaged_result_is_never_reported(db,damage):
    batch=reconcile(db,LEFT,RIGHT)[0]["batch"]
    with pytest.raises(RuntimeError), db.transaction():
        db.execute(damage,(batch,))
        report(db,batch)
    assert report(db,batch)["batch"]==batch

def test_many_unmatched_rows_stay_fast(db,tmp_path):
    left="".join(f"F1,L{i},2026-12-01,CALL,USD,1\n" for i in range(20000))
    right="".join(f"R{i},F1,12/01/2026,Capital Call,{'x' if i%2 else 1},USD\n" for i in range(20000))
    db.execute("SET statement_timeout='5s'")
    try:
        data=compare(db,tmp_path,left,right)
    finally:
        db.execute("RESET statement_timeout")
    assert len(data["results"])==30000 and len(data["set_aside"])==10000

CASES=json.loads((FIX/"csv_cases.json").read_text())

# The browser version splits CSV in TypeScript. Both must pass the same cases.
@pytest.mark.parametrize("case",CASES,ids=[c["name"] for c in CASES])
def test_csv_splitting(case):
    payload=case["text"].encode()
    if case.get("error"):
        with pytest.raises(ValueError):
            list(split("internal",payload))
    else:
        assert [[line,fields] for line,fields in split("internal",payload)]==case["rows"]
