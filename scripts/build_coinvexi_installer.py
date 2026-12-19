#!/usr/bin/env python3
"""Build the self-contained COINVEXI setup script from coinvexi-app/ sources."""
from __future__ import annotations

import base64
import gzip
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "coinvexi-app"
OUTPUT = ROOT / "coinvexi-setup.sh"
FILES = [
    "index.html",
    "src/main.js",
    "src/style.css",
    "src/coinvexi.css",
    "server/server.mjs",
    "server/server.test.mjs",
    "server/admin.html",
    "server/.env.example",
    "deploy/nginx-site.conf",
    "deploy/coinvexi-api.service",
    "install.sh",
    "update.sh",
    "vite.config.js",
    "src/three/scene.js",
    "public/images/work-nebula.jpg",
    "public/images/telegram-stars.png",
    "public/images/toncoin.png",
    "public/images/telegram-premium.png",
    "public/robots.txt",
    "package.json",
    "package-lock.json",
    "public/favicon.svg",
    ".gitignore",
]

HEADER = r'''#!/usr/bin/env bash
# ════════════════════════════════════════════════════════════════════
#  COINVEXI — self-contained one-command installer
#  Includes the storefront, order API, admin panel, Nginx config and assets.
#  Auto-tunes low-memory VPSs (swap/Node heap) and limits the HTTPS wait.
#
#  Usage:
#    sudo bash coinvexi-setup.sh
#    DOMAIN=example.com SSL_EMAIL=you@example.com sudo -E bash coinvexi-setup.sh
#    COINVEXI_DIR=/opt/coinvexi API_PORT=9273 sudo -E bash coinvexi-setup.sh
#    COINVEXI_ONLY_FILES=1 COINVEXI_DIR=/tmp/coinvexi sudo -E bash coinvexi-setup.sh
#
#  Default domain: vortexnett.shop. HTTPS is requested automatically with
#  Let's Encrypt when DNS points here and ports 80/443 are reachable.
#  Existing VortexNet runtime data and server/.env are left untouched.
# ════════════════════════════════════════════════════════════════════
set -euo pipefail

c_reset=$'\033[0m'; c_gold=$'\033[38;5;179m'; c_cyan=$'\033[38;5;81m'; c_red=$'\033[38;5;203m'; c_dim=$'\033[2m'
log()  { printf "%s▸%s %s\n" "$c_cyan" "$c_reset" "$*"; }
ok()   { printf "%s✓%s %s\n" "$c_gold" "$c_reset" "$*"; }
warn() { printf "%s!%s %s\n" "$c_gold" "$c_reset" "$*"; }
die()  { printf "%s✗ %s%s\n" "$c_red" "$*" "$c_reset" >&2; exit 1; }

[[ "${EUID:-$(id -u)}" -eq 0 ]] || die "Run as root: sudo bash coinvexi-setup.sh"
[[ "${1:-}" != "--help" ]] || { echo "Usage: sudo bash coinvexi-setup.sh  [DOMAIN=vortexnett.shop] [SSL_EMAIL=none] [API_PORT=9273]"; exit 0; }

API_PORT="${API_PORT:-9273}"
DOMAIN="${DOMAIN:-vortexnett.shop}"
SSL_EMAIL="${SSL_EMAIL:-none}"
[[ "$API_PORT" =~ ^[0-9]{1,5}$ ]] && (( API_PORT >= 1024 && API_PORT <= 65535 )) || die "API_PORT must be between 1024 and 65535."
[[ "$DOMAIN" == "_" || "$DOMAIN" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] || die "Invalid domain: ${DOMAIN}"

find_app_dir() {
  local candidate
  for candidate in "${COINVEXI_DIR:-}" "${VORTEXNET_DIR:-}" "${NORKHIZ_DIR:-}" /opt/coinvexi /opt/vortexnet /opt/1387eiman/1387eiman /opt/1387eiman /srv/coinvexi /srv/vortexnet; do
    [[ -n "$candidate" ]] || continue
    if [[ -f "$candidate/package.json" && -f "$candidate/vite.config.js" && -f "$candidate/install.sh" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}
APP_DIR="$(find_app_dir || true)"
if [[ -z "$APP_DIR" ]]; then
  APP_DIR="${COINVEXI_DIR:-${VORTEXNET_DIR:-${NORKHIZ_DIR:-/opt/coinvexi}}}"
  log "No existing app found — fresh install into ${APP_DIR}"
fi
APP_DIR="$(realpath -m -- "$APP_DIR")"
[[ "$APP_DIR" != "/" && "$APP_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "COINVEXI_DIR must be a non-root absolute path using only letters, digits, /, ., _ and -."
[[ "$APP_DIR" != /root && "$APP_DIR" != /root/* && "$APP_DIR" != /home && "$APP_DIR" != /home/* ]] || die "Use /opt or /srv for COINVEXI_DIR; the isolated service cannot read home directories."
mkdir -p "$APP_DIR"
cd "$APP_DIR"
ok "Application directory: ${APP_DIR}"

write_file() {  # write_file <relative-path> <sha256> < <base64-gzip>
  local relative="$1" expected="$2" temporary
  temporary="$(mktemp)"
  base64 -d | gzip -dc > "$temporary" || { rm -f "$temporary"; die "Could not extract ${relative}."; }
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s  %s\n' "$expected" "$temporary" | sha256sum -c - >/dev/null 2>&1 \
      || { rm -f "$temporary"; die "Checksum mismatch for ${relative}; setup file may be corrupted."; }
  fi
  chmod 0644 "$temporary"
  mkdir -p "$(dirname "$relative")"
  mv "$temporary" "$relative"
  ok "written: ${relative}"
}

log "Extracting COINVEXI storefront and installer files…"
'''

FOOTER = r'''

if [[ "${COINVEXI_ONLY_FILES:-0}" == "1" ]]; then
  ok "Files extracted (COINVEXI_ONLY_FILES=1 — installation skipped)."
  exit 0
fi

chmod +x install.sh update.sh
log "Running the automatic installer; this may take a few minutes…"
API_PORT="$API_PORT" DOMAIN="$DOMAIN" SSL_EMAIL="$SSL_EMAIL" COINVEXI_USE_PREBUILT_DIST=1 bash install.sh --domain "$DOMAIN" --ssl "$SSL_EMAIL"

PUBLIC_IP="$(curl -fsS --max-time 4 https://api.ipify.org 2>/dev/null || echo '<SERVER-IP>')"
DISPLAY_DOMAIN="$DOMAIN"
if [[ -z "$DISPLAY_DOMAIN" || "$DISPLAY_DOMAIN" == "_" ]]; then DISPLAY_DOMAIN="$PUBLIC_IP"; fi
if [[ -d "/etc/letsencrypt/live/${DOMAIN}" && "$DOMAIN" != "_" ]]; then SITE_URL="https://${DOMAIN}/";
elif [[ "$DOMAIN" != "_" ]]; then SITE_URL="http://${DOMAIN}/";
else SITE_URL="http://${PUBLIC_IP}/"; fi

echo
ok "COINVEXI is installed → ${SITE_URL}"
ok "Admin panel → ${SITE_URL%/}/admin"
echo "${c_dim}The installer prints a one-time admin setup token on first install. Use it once at /admin.${c_reset}"
echo "${c_dim}Review product names, support and payment instructions in the admin panel before accepting orders.${c_reset}"
'''


def main() -> None:
    dist_dir = APP / "dist"
    if not (dist_dir / "index.html").is_file():
        raise SystemExit("Build coinvexi-app first with `npm ci && npm run build`.")
    dist_files = sorted(path.relative_to(APP).as_posix() for path in dist_dir.rglob("*") if path.is_file())
    embedded_files = [*FILES, *dist_files]
    parts = [HEADER]
    for relative in embedded_files:
        data = (APP / relative).read_bytes()
        digest = hashlib.sha256(data).hexdigest()
        payload = base64.b64encode(gzip.compress(data, compresslevel=9, mtime=0)).decode("ascii")
        marker = f"CXEOF_{hashlib.sha1(relative.encode()).hexdigest()[:12]}"
        parts.append(f'write_file "{relative}" "{digest}" <<\'{marker}\'\n')
        for start in range(0, len(payload), 76):
            parts.append(payload[start:start + 76] + "\n")
        parts.append(marker + "\n")
    parts.append(FOOTER)
    OUTPUT.write_text("".join(parts), encoding="utf-8")
    OUTPUT.chmod(0o755)
    print(f"Wrote {OUTPUT.relative_to(ROOT)} ({OUTPUT.stat().st_size:,} bytes; {len(embedded_files)} embedded files, including the prebuilt storefront)")


if __name__ == "__main__":
    main()
