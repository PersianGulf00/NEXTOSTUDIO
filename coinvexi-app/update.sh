#!/usr/bin/env bash
# Deploy the bundled, prebuilt COINVEXI storefront without compiling on the VPS.
set -euo pipefail
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { echo "Run as root: sudo bash update.sh" >&2; exit 1; }
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_ROOT="/var/www/coinvexi"
cd "$SCRIPT_DIR"

log() { printf '▸ %s\n' "$*"; }
ok() { printf '✓ %s\n' "$*"; }

# The installer embeds dist/ so small VPS instances do not need npm install/build.
[[ -s dist/index.html ]] || { echo "Prebuilt storefront missing: dist/index.html. Extract the latest coinvexi-setup.sh first." >&2; exit 1; }
log "Deploying the prebuilt storefront (no npm install or build on this server)…"
mkdir -p "$WEB_ROOT"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete dist/ "$WEB_ROOT/"
else
  find "$WEB_ROOT" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
  cp -a dist/. "$WEB_ROOT/"
fi
chown -R root:root "$WEB_ROOT"
find "$WEB_ROOT" -type d -exec chmod 755 {} +
find "$WEB_ROOT" -type f -exec chmod 644 {} +
ok "Prebuilt storefront files deployed."

if command -v systemctl >/dev/null 2>&1 && systemctl cat coinvexi-api >/dev/null 2>&1; then
  log "Restarting the COINVEXI API service…"
  systemctl restart coinvexi-api
  ok "COINVEXI API service restarted."
fi

command -v nginx >/dev/null 2>&1 || { echo "Nginx is not installed; refusing to report a successful update." >&2; exit 1; }
log "Checking and reloading Nginx…"
nginx -t
if command -v systemctl >/dev/null 2>&1; then
  systemctl reload nginx 2>/dev/null || nginx -s reload
else
  nginx -s reload
fi
ok "COINVEXI storefront updated without a server-side build."
