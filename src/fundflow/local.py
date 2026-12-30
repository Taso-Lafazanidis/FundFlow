"""One private PostgreSQL cluster per workspace. No TCP listener."""
import fcntl
import os
import subprocess
from contextlib import contextmanager
from pathlib import Path

import pgserver
import psycopg

ROOT = Path(__file__).resolve().parents[2]
BIN = Path(pgserver.__file__).parent / "pginstall/bin"


@contextmanager
def database(home):
    home = home.resolve()
    home.mkdir(mode=0o700, parents=True, exist_ok=True)
    if home.stat().st_uid != os.getuid() or home.stat().st_mode & 0o077:
        raise ValueError("Use a private database directory (mode 700)")
    data = home / "pgdata"
    # Run in the private directory so relative socket paths also work on macOS.
    def run(tool, *args):
        subprocess.run([str(BIN / tool), *args], check=True, cwd=home,
                       stdout=subprocess.DEVNULL, env={**os.environ, "LC_ALL":"C"})

    with (home / "lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not (data / "PG_VERSION").exists():
            run("initdb", "-D", "pgdata", "-U", "fundflow", "--encoding=UTF8",
                "--locale=C", "--auth-host=reject", "--auth-local=trust")
        run("pg_ctl", "-D", "pgdata", "-l", str(home/"postgres.log"), "-w",
            "-o", "-c listen_addresses='' -c unix_socket_directories=. -c unix_socket_permissions=0700", "start")
        try:
            with psycopg.connect(host=str(data), dbname="postgres", user="fundflow",
                                 port=5432, autocommit=True) as conn:
                conn.execute((ROOT/"sql/schema.sql").read_text())
                yield conn
        finally:
            run("pg_ctl", "-D", "pgdata", "-w", "-m", "fast", "stop")
