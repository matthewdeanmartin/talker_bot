import json
from pathlib import Path

import pytest

from policy_fetcher import servers

DATA = json.loads(servers.SERVERS.read_text(encoding="utf-8"))
LISTED = set(Path("servers.txt").read_text(encoding="utf-8").split())


def test_every_listed_server_is_reviewed():
    assert set(DATA) == LISTED


@pytest.mark.parametrize("name", sorted(DATA))
def test_quotes_come_from_the_saved_policy(name):
    clauses = DATA[name]["clauses"]
    if not clauses:
        return
    saved = servers.squash(Path(f"policies/{name}.txt").read_text(encoding="utf-8"))
    for clause in clauses:
        assert servers.squash(clause["quote"]) in saved


def test_groups_match_their_clauses():
    for name, entry in DATA.items():
        labels = {c["label"] for c in entry["clauses"]}
        assert ("ban" in labels) == (entry["group"] == "ban"), name
        if entry["group"] == "permission":
            assert "permission" in labels, name


def test_readme_lists_the_reviewed_data():
    readme = servers.README.read_text(encoding="utf-8")
    assert servers.rewrite(readme, DATA) == readme


def test_compare_and_accept():
    entry = {"known": ["Bots: old rule"], "active": 1, "signups": "open"}
    live = {
        "rules": [{"text": "Be nice", "hint": "No  AI\nagents"}],
        "usage": {"users": {"active_month": 5}},
        "registrations": {"enabled": True, "approval_required": True},
    }
    assert servers.compare(entry, live) == ["NEW   No AI agents", "GONE  Bots: old rule"]
    servers.accept(entry, live, "2027-01-01")
    assert entry == {
        "known": ["No AI agents"],
        "active": 5,
        "signups": "approval",
        "checked": "2027-01-01",
    }
    assert servers.compare(entry, live) == []
    assert servers.signups({"enabled": False}) == "closed"
