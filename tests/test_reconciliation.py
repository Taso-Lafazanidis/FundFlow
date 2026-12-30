import json
import pytest
from fundflow.local import ROOT,database
from fundflow.pipeline import reconcile,report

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
            for table in ("source_file","cash_flow","batch","result")]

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
    ("Value","Total"), ("31500.00","31500.009"), ("31500.00","1e3"),
    ("31500.00","-100"), ("USD","EUR"), ("12/02","13/42"),
    ("Capital Call","Transfer"), ("B,F001",",F001"), ("B,F001","B,"),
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
    assert b["delta"]==-1
    assert b["status"]=="amount mismatch + type mismatch + date mismatch"

def test_private_socket(db):
    assert db.execute("show listen_addresses").fetchone()==("",)
