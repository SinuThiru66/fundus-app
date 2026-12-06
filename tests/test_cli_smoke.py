"""CLI smoke tests: every read-only subcommand that needs no network runs against a temporary database."""
import pytest

from fundus import cli


@pytest.fixture
def db_path(tmp_path):
    path = tmp_path / "t.sqlite"
    from fundus import Store
    st = Store(path)
    st.close()
    return path


CASES = [
    ("search", ["search", "ai"]),
    ("overview", ["overview"]),
    ("exhibits list", ["exhibits", "list"]),
    ("exhibits list --project", ["exhibits", "list", "--project", "no-such-project"]),
    ("project list", ["project", "list"]),
    ("exhibits set list", ["exhibits", "set", "list"]),
    ("exhibits deck list", ["exhibits", "deck", "list"]),
    ("datasets search", ["datasets", "search", "ai"]),
    ("research list", ["research", "list"]),
    ("photos search", ["photos", "search", "test"]),
    ("review list", ["review", "list"]),
    ("trash list", ["trash", "list"]),
    ("archive list", ["archive", "list"]),
    ("exhibits locks", ["exhibits", "locks"]),
    ("db status", ["db", "status"]),
    ("health", ["health"]),
    ("verified --by-session", ["verified", "--by-session"]),
    ("usage-noise dry run", ["usage-noise"]),
]


@pytest.mark.parametrize("name,args", CASES, ids=[c[0] for c in CASES])
def test_cli_smoke(db_path, capsys, name, args):
    code = cli.main(["--db", str(db_path), *args])
    assert code == 0
    assert capsys.readouterr().out.strip(), "the command must print something"
