#!/usr/bin/env python3
"""Apply the small set of settings needed when Synapse is behind Caddy."""

import os
import re
import sys
from pathlib import Path
from typing import NoReturn


def fail(message: str) -> NoReturn:
    print(f"configure.py: {message}", file=sys.stderr)
    raise SystemExit(1)


domain = os.environ.get("DOMAIN", "")
if not domain:
    fail("DOMAIN is not set")

config_path = Path(os.environ.get("SYNAPSE_CONFIG_PATH", "/data/homeserver.yaml"))
if config_path.is_symlink() or not config_path.is_file():
    fail(f"expected a regular config file at {config_path}")

text = config_path.read_text(encoding="utf-8")
server_name_line = next(
    (line for line in text.splitlines() if re.match(r"^server_name\s*:", line)),
    None,
)
if server_name_line is None:
    fail("homeserver.yaml has no top-level server_name")
server_name = server_name_line.split(":", 1)[1].strip().strip("\"'")
if server_name != domain:
    fail(
        f"homeserver server_name is {server_name!r}, but DOMAIN is {domain!r}; "
        "a Matrix server name cannot be changed after initialization"
    )

lines = text.splitlines()
listener_start = next(
    (
        i
        for i, line in enumerate(lines)
        if re.match(r"^  - port\s*:\s*['\"]?8008['\"]?\s*(?:#.*)?$", line)
    ),
    None,
)
if listener_start is None:
    fail("could not find the generated HTTP listener on port 8008")

listener_end = len(lines)
for i in range(listener_start + 1, len(lines)):
    if re.match(r"^  - (?:port|path)\s*:", lines[i]) or re.match(
        r"^[A-Za-z_][A-Za-z0-9_-]*\s*:", lines[i]
    ):
        listener_end = i
        break

forwarded_line = next(
    (
        i
        for i in range(listener_start + 1, listener_end)
        if re.match(r"^\s*x_forwarded\s*:", lines[i])
    ),
    None,
)
if forwarded_line is None:
    fail("the port 8008 listener has no x_forwarded setting")

new_forwarded_line = re.sub(
    r"(?i)(^\s*x_forwarded\s*:\s*)(?:true|false)(\s*(?:#.*)?)$",
    r"\1true\2",
    lines[forwarded_line],
)
if new_forwarded_line == lines[forwarded_line] and not re.search(
    r"(?i)^\s*x_forwarded\s*:\s*true\b", lines[forwarded_line]
):
    fail("could not safely update x_forwarded on the port 8008 listener")
lines[forwarded_line] = new_forwarded_line

base_url = f"https://{domain}/"
base_url_line = next(
    (i for i, line in enumerate(lines) if re.match(r"^public_baseurl\s*:", line)),
    None,
)
if base_url_line is None:
    lines.extend(
        [
            "",
            "# Required for the Ubuntu 22.04 Caddy reverse-proxy setup.",
            f'public_baseurl: "{base_url}"',
        ]
    )
else:
    lines[base_url_line] = f'public_baseurl: "{base_url}"'

server_well_known_line = next(
    (
        i
        for i, line in enumerate(lines)
        if re.match(r"^serve_server_wellknown\s*:", line)
    ),
    None,
)
if server_well_known_line is None:
    lines.append("serve_server_wellknown: true")
else:
    lines[server_well_known_line] = "serve_server_wellknown: true"

updated = "\n".join(lines).rstrip() + "\n"
changed = updated != text
if changed:
    temporary = config_path.with_name(f".{config_path.name}.{os.getpid()}.tmp")
    temporary.write_text(updated, encoding="utf-8")
    temporary.chmod(0o640)
    temporary.replace(config_path)

print(f"CONFIG_UPDATED={1 if changed else 0}")
