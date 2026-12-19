#!/usr/bin/env bash
# Rebuild/redeploy COINVEXI storefront and restart the private API service.
set -euo pipefail
[[ "${EUID:-$(id -u)}" -eq 0 ]] || { echo "Run as root: sudo bash update.sh" >&2; exit 1; }
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_ROOT="/var/www/coinvexi"
cd "$SCRIPT_DIR"

command -v node >/dev/null 2>&1 || { echo "Node.js 18+ is required." >&2; exit 1; }
[[ -f package-lock.json ]] && npm ci --no-audit --no-fund || npm install --no-audit --no-fund
npm run build
[[ -f dist/index.html ]] || { echo "Build failed: dist/index.html not found." >&2; exit 1; }
mkdir -p "$WEB_ROOT"
if command -v rsync >/dev/null 2>&1; then rsync -a --delete dist/ "$WEB_ROOT/";
else rm -rf "${WEB_ROOT:?}"/* && cp -a dist/. "$WEB_ROOT/"; fi
chown -R root:root "$WEB_ROOT"
find "$WEB_ROOT" -type d -exec chmod 755 {} +
find "$WEB_ROOT" -type f -exec chmod 644 {} +
if systemctl cat coinvexi-api >/dev/null 2>&1; then systemctl restart coinvexi-api; fi
nginx -t && { systemctl reload nginx 2>/dev/null || nginx -s reload; }
echo "✓ COINVEXI storefront updated."
