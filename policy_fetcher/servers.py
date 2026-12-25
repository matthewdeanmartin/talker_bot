"""Keep the reviewed server rules honest, and list them in the README.

``worker/src/policy/servers.json`` holds what a person decided about each
server's bot and AI rules. talker_bot enforces it. This module never changes a
decision. It compares the file with the live servers, reports wording nobody has
reviewed, and rewrites the README list.

    python -m policy_fetcher.servers            # compare with the live servers
    python -m policy_fetcher.servers --accept   # after reading the report
    python -m policy_fetcher.servers --readme   # rewrite the README list only
"""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import json
import re
import sys
from pathlib import Path
from typing import Any

import httpx2

from policy_fetcher.fetcher import HEADERS

SERVERS = Path("worker/src/policy/servers.json")
README = Path("README.md")
START = "<!-- servers:start -->"
END = "<!-- servers:end -->"
LARGE = 1800  # monthly active accounts

# The same words worker/src/policy/rules.ts looks for.
ABOUT_BOTS = re.compile(
    r"\b(AI|A\.I\.|LLMs?|bots?|automat\w*|generative|unlisted|KI|IA|agents?)\b",
    re.IGNORECASE | re.ASCII,
)

GROUPS = {
    "bots": (
        "Bots are welcome, with conditions",
        "The best places to start. talker_bot follows these conditions by itself.",
    ),
    "silent": (
        "No written rule about AI bots",
        "Allowed as far as the rules say. talker_bot falls back to its unwritten rules here.",
    ),
    "mixed": (
        "Not only AI text",
        "Disclosure is required, and an account that posts nothing but AI text breaks the rules. "
        "You would need to write some posts yourself.",
    ),
    "permission": ("Ask first", "Get permission before you create the account."),
    "ban": ("No AI bots", "Don't create the account here."),
}


def squash(text: str | None) -> str:
    return " ".join((text or "").split())


def bot_rules(rules: list[dict[str, Any]]) -> list[str]:
    lines = [squash(rule.get(key)) for rule in rules for key in ("text", "hint")]
    return [line for line in dict.fromkeys(lines) if ABOUT_BOTS.search(line)]


def signups(registrations: dict[str, Any]) -> str:
    if not registrations.get("enabled"):
        return "closed"
    return "approval" if registrations.get("approval_required") else "open"


def compare(entry: dict[str, Any], live: dict[str, Any]) -> list[str]:
    """What a person should read before trusting this entry again."""
    now = bot_rules(live.get("rules", []))
    known = entry["known"]
    return [f"NEW   {line}" for line in now if line not in known] + [
        f"GONE  {line}" for line in known if line not in now
    ]


def accept(entry: dict[str, Any], live: dict[str, Any], today: str) -> None:
    entry["known"] = bot_rules(live.get("rules", []))
    entry["active"] = live["usage"]["users"]["active_month"]
    entry["signups"] = signups(live["registrations"])
    entry["checked"] = today


def table(servers: dict[str, dict[str, Any]]) -> str:
    """Large servers that can still be joined. The rest get one line at the end."""
    large = {
        name: e
        for name, e in servers.items()
        if (e["active"] or 0) >= LARGE and not e.get("unsupported")
    }
    out: list[str] = []
    for group, (title, intro) in GROUPS.items():
        rows = sorted(
            (
                (name, e)
                for name, e in large.items()
                if e["group"] == group and e["signups"] != "closed"
            ),
            key=lambda row: -row[1]["active"],
        )
        out += [
            f"### {title}",
            "",
            intro,
            "",
            "| Server | Active a month | Sign-ups | What it says | Checked |",
            "|---|---:|---|---|---|",
        ]
        for name, e in rows:
            language = "" if e["lang"] == "en" else f" ({e['lang']})"
            out.append(
                f"| [{name}](https://{name}/about){language} | {e['active']:,} "
                f"| {e['signups']} | {e['note']} | {e['checked']} |"
            )
        out.append("")
    closed = sorted(name for name, e in large.items() if e["signups"] == "closed")
    out += [f"Closed to new accounts when we checked: {', '.join(closed)}.", ""]
    return "\n".join(out)


def rewrite(readme: str, servers: dict[str, dict[str, Any]]) -> str:
    head, rest = readme.split(START)
    _, tail = rest.split(END)
    return f"{head}{START}\n\n{table(servers)}\n{END}{tail}"


async def fetch(client: httpx2.AsyncClient, name: str) -> dict[str, Any] | None:
    try:
        response = await client.get(f"https://{name}/api/v2/instance")
        response.raise_for_status()
        return response.json()
    except (httpx2.HTTPError, ValueError):
        return None


async def live_servers(names: list[str]) -> dict[str, dict[str, Any] | None]:
    async with httpx2.AsyncClient(
        headers=HEADERS, timeout=20.0, follow_redirects=True
    ) as client:
        found = await asyncio.gather(*(fetch(client, name) for name in names))
    return dict(zip(names, found, strict=True))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--accept", action="store_true", help="record what is live now")
    parser.add_argument("--readme", action="store_true", help="only rewrite the README")
    args = parser.parse_args(argv)
    sys.stdout.reconfigure(encoding="utf-8")
    servers = json.loads(SERVERS.read_text(encoding="utf-8"))

    changed = 0
    if not args.readme:
        for name, live in asyncio.run(live_servers(list(servers))).items():
            if live is None or "usage" not in live:
                print(f"{name}: unreachable")
                continue
            notes = compare(servers[name], live)
            changed += bool(notes)
            for line in notes:
                print(f"{name}: {line}")
            if args.accept:
                accept(servers[name], live, dt.date.today().isoformat())
        if args.accept:
            text = json.dumps(servers, ensure_ascii=False, indent=2) + "\n"
            SERVERS.write_text(text, encoding="utf-8", newline="\n")
    if args.accept or args.readme:
        readme = rewrite(README.read_text(encoding="utf-8"), servers)
        README.write_text(readme, encoding="utf-8", newline="\n")
    elif changed:
        print("\nRead these, update clauses and rules by hand, then run --accept.")
    return 1 if changed and not args.accept else 0


if __name__ == "__main__":
    raise SystemExit(main())
