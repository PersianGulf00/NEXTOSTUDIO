#!/usr/bin/env bash
# COINVEXI one-click Linux installer (Ubuntu/Debian/RHEL/Rocky/Alma).
# The setup wrapper passes DOMAIN and SSL_EMAIL; default storefront: vortexnett.shop.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

APP_NAME="coinvexi"
WEB_ROOT="/var/www/${APP_NAME}"
SERVICE_NAME="coinvexi-api"
DOMAIN="${DOMAIN:-}"
SSL_EMAIL="${SSL_EMAIL:-none}"
API_PORT="${API_PORT:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

c_reset=$'\033[0m'; c_gold=$'\033[38;5;179m'; c_cyan=$'\033[38;5;81m'; c_red=$'\033[38;5;203m'; c_dim=$'\033[2m'
log()  { printf "%s▸%s %s\n" "$c_cyan" "$c_reset" "$*"; }
ok()   { printf "%s✓%s %s\n" "$c_gold" "$c_reset" "$*"; }
warn() { printf "%s!%s %s\n" "$c_gold" "$c_reset" "$*"; }
die()  { printf "%s✗ %s%s\n" "$c_red" "$*" "$c_reset" >&2; exit 1; }

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  die "برای نصب سرویس‌ها و پیکربندی Nginx، دستور را با sudo اجرا کن: sudo bash coinvexi-setup.sh"
fi

PKG=""
if command -v apt-get >/dev/null 2>&1; then PKG="apt";
elif command -v dnf >/dev/null 2>&1; then PKG="dnf";
elif command -v yum >/dev/null 2>&1; then PKG="yum";
fi
[[ -n "$PKG" ]] || die "سیستم‌عامل پشتیبانی‌شده پیدا نشد (apt/dnf/yum لازم است)."

pkg_install() {
  case "$PKG" in
    apt) apt-get update -qq && env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" ;;
    dnf) dnf install -y -q "$@" ;;
    yum) yum install -y -q "$@" ;;
  esac
}

usage() {
  cat <<EOF
COINVEXI installer
  sudo bash install.sh [--domain vortexnett.shop] [--ssl none|email@example.com]
  sudo bash install.sh --help
Options:
  --domain NAME   دامنه سایت (پیش‌فرض vortexnett.shop)
  --ssl EMAIL     گواهی رایگان Let's Encrypt؛ none یعنی بدون ایمیل
EOF
}
while [[ $# -gt 0 ]]; do
  case "$1" in
    --domain) DOMAIN="${2:?--domain نیاز به مقدار دارد}"; shift 2 ;;
    --ssl) SSL_EMAIL="${2:?--ssl نیاز به مقدار دارد}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "گزینه ناشناخته: $1" ;;
  esac
done

ENV_FILE="$SCRIPT_DIR/server/coinvexi.env"
ENV_EXAMPLE="$SCRIPT_DIR/server/.env.example"
if [[ ! -f "$ENV_FILE" ]]; then
  [[ -f "$ENV_EXAMPLE" ]] || die "فایل نمونه تنظیمات پیدا نشد: $ENV_EXAMPLE"
  install -m 600 "$ENV_EXAMPLE" "$ENV_FILE"
fi
if [[ -z "$API_PORT" ]]; then API_PORT="$(grep -E '^API_PORT=' "$ENV_FILE" | tail -1 | cut -d= -f2 | tr -d '\r' || true)"; fi
API_PORT="${API_PORT:-9273}"
if [[ -z "$DOMAIN" ]]; then DOMAIN="$(grep -E '^SITE_DOMAIN=' "$ENV_FILE" | tail -1 | cut -d= -f2 | tr -d '\r' || true)"; fi
DOMAIN="${DOMAIN:-vortexnett.shop}"
[[ "$API_PORT" =~ ^[0-9]{1,5}$ ]] && (( API_PORT >= 1024 && API_PORT <= 65535 )) || die "API_PORT باید عددی بین 1024 تا 65535 باشد."
[[ "$DOMAIN" == "_" || "$DOMAIN" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] || die "نام دامنه معتبر نیست: $DOMAIN"

set_env_value() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  grep -v "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
}
set_env_value API_PORT "$API_PORT"
set_env_value API_HOST 127.0.0.1
set_env_value SITE_DOMAIN "$DOMAIN"
set_env_value NODE_ENV production
BOOTSTRAP_TOKEN="$(grep -E '^ADMIN_SETUP_TOKEN=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '\r' || true)"
if [[ -z "$BOOTSTRAP_TOKEN" ]]; then
  BOOTSTRAP_TOKEN="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
  set_env_value ADMIN_SETUP_TOKEN "$BOOTSTRAP_TOKEN"
fi
chmod 600 "$ENV_FILE"

ensure_node() {
  if command -v node >/dev/null 2>&1; then
    local major; major="$(node -v | sed -E 's/^v([0-9]+).*/\1/')"
    if [[ "$major" -ge 18 ]]; then ok "Node.js $(node -v) آماده است"; return; fi
    warn "نسخه Node.js قدیمی است؛ نسخه 22 نصب می‌شود."
  fi
  log "در حال نصب Node.js 22…"
  case "$PKG" in
    apt)
      pkg_install ca-certificates curl gnupg
      install -d -m 0755 /etc/apt/keyrings
      curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --batch --yes --dearmor -o /etc/apt/keyrings/nodesource.gpg
      echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
      pkg_install nodejs
      ;;
    dnf|yum)
      curl -fsSL https://rpm.nodesource.com/setup_22.x | bash -
      pkg_install nodejs
      ;;
  esac
  command -v node >/dev/null 2>&1 || die "نصب Node.js موفق نشد."
  ok "Node.js $(node -v) نصب شد"
}

cd "$SCRIPT_DIR"
ensure_node
if [[ "${COINVEXI_USE_PREBUILT_DIST:-0}" == "1" && -f dist/index.html ]]; then
  ok "نسخه ازپیش‌ساخته‌شده فروشگاه آماده است؛ ساخت روی سرور رد می‌شود."
else
  command -v npm >/dev/null 2>&1 || die "npm پیدا نشد."
  log "در حال نصب وابستگی‌ها…"
  if [[ -f package-lock.json ]]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
  log "در حال ساخت نسخه نهایی فروشگاه…"
  npm run build
fi
[[ -f dist/index.html ]] || die "نسخه فروشگاه پیدا نشد: dist/index.html موجود نیست."
ok "فایل‌های آماده فروشگاه: $(du -sh dist | cut -f1)"

log "در حال انتشار فایل‌های سایت در ${WEB_ROOT}…"
mkdir -p "$WEB_ROOT"
if command -v rsync >/dev/null 2>&1; then rsync -a --delete dist/ "$WEB_ROOT/";
else rm -rf "${WEB_ROOT:?}"/* && cp -a dist/. "$WEB_ROOT/"; fi
chown -R root:root "$WEB_ROOT"
find "$WEB_ROOT" -type d -exec chmod 755 {} +
find "$WEB_ROOT" -type f -exec chmod 644 {} +

if ! command -v nginx >/dev/null 2>&1; then log "در حال نصب Nginx…"; pkg_install nginx; fi
command -v systemctl >/dev/null 2>&1 || die "این نصب‌کننده به systemd نیاز دارد."

# Keep the legacy VortexNet data and environment untouched; the new service has its own files.
mkdir -p "$SCRIPT_DIR/server/coinvexi-data"
if getent passwd nginx >/dev/null 2>&1; then SERVICE_USER="nginx"; SERVICE_GROUP="$(id -gn nginx)"
elif getent passwd www-data >/dev/null 2>&1; then SERVICE_USER="www-data"; SERVICE_GROUP="$(id -gn www-data)"
else die "کاربر سرویس Nginx پیدا نشد (nginx یا www-data)."; fi
chown -R "$SERVICE_USER:$SERVICE_GROUP" "$SCRIPT_DIR/server/coinvexi-data"
chmod 700 "$SCRIPT_DIR/server/coinvexi-data"
chown root:"$SERVICE_GROUP" "$ENV_FILE"
chmod 640 "$ENV_FILE"

# Stop the previous VortexNet service if this is an in-place product conversion; data is not deleted.
if systemctl is-active --quiet norkhiz-api 2>/dev/null; then systemctl stop norkhiz-api; warn "سرویس قدیمی norkhiz-api متوقف شد؛ داده‌های آن دست‌نخورده ماند."; fi
systemctl disable norkhiz-api >/dev/null 2>&1 || true

[[ -f deploy/coinvexi-api.service && -f deploy/nginx-site.conf ]] || die "فایل‌های استقرار ناقص هستند."

NODE_BIN="$(command -v node)"
TMPUNIT="$(mktemp)"
sed -e "s#__APPDIR__#${SCRIPT_DIR}#g" -e "s#__NODE__#${NODE_BIN}#g" \
    -e "s#__SERVICE_USER__#${SERVICE_USER}#g" -e "s#__SERVICE_GROUP__#${SERVICE_GROUP}#g" \
    deploy/coinvexi-api.service > "$TMPUNIT"
install -m 644 "$TMPUNIT" "/etc/systemd/system/${SERVICE_NAME}.service"
rm -f "$TMPUNIT"
systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
systemctl restart "$SERVICE_NAME"
ok "سرویس خصوصی COINVEXI روی 127.0.0.1:${API_PORT} اجرا شد."

# Reuse the known legacy AETHER site file only when it is the existing VortexNet vhost for this domain.
NGINX_SITE_NAME="$APP_NAME"
if [[ -d /etc/nginx/sites-available ]]; then
  if [[ -f /etc/nginx/sites-available/aether ]] && grep -Fq '/var/www/aether' /etc/nginx/sites-available/aether && grep -Fq "$DOMAIN" /etc/nginx/sites-available/aether; then
    NGINX_SITE_NAME="aether"
  fi
  NGINX_SITE_FILE="/etc/nginx/sites-available/${NGINX_SITE_NAME}"
  if [[ "$NGINX_SITE_NAME" == "aether" && -f "$NGINX_SITE_FILE" ]]; then cp -a "$NGINX_SITE_FILE" "${NGINX_SITE_FILE}.pre-coinvexi-$(date +%Y%m%d%H%M%S).bak"; fi
  TMPNGINX="$(mktemp)"
  sed -e "s#__DOMAIN__#${DOMAIN}#g" -e "s#__ROOT__#${WEB_ROOT}#g" -e "s#__APIPORT__#${API_PORT}#g" deploy/nginx-site.conf > "$TMPNGINX"
  install -m 644 "$TMPNGINX" "$NGINX_SITE_FILE"
  ln -sfn "$NGINX_SITE_FILE" "/etc/nginx/sites-enabled/${NGINX_SITE_NAME}"
  rm -f "$TMPNGINX"
else
  NGINX_SITE_NAME="${APP_NAME}.conf"
  if [[ -f /etc/nginx/conf.d/aether.conf ]] && grep -Fq '/var/www/aether' /etc/nginx/conf.d/aether.conf && grep -Fq "$DOMAIN" /etc/nginx/conf.d/aether.conf; then
    NGINX_SITE_NAME="aether.conf"
  fi
  TMPNGINX="$(mktemp)"
  sed -e "s#__DOMAIN__#${DOMAIN}#g" -e "s#__ROOT__#${WEB_ROOT}#g" -e "s#__APIPORT__#${API_PORT}#g" deploy/nginx-site.conf > "$TMPNGINX"
  install -m 644 "$TMPNGINX" "/etc/nginx/conf.d/${NGINX_SITE_NAME}"
  rm -f "$TMPNGINX"
fi
nginx -t
systemctl enable nginx >/dev/null 2>&1 || true
systemctl reload nginx 2>/dev/null || systemctl restart nginx
ok "Nginx برای ${DOMAIN} تنظیم شد."

# Open only the public web ports. The API/admin process is loopback-only.
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 'Nginx Full' >/dev/null 2>&1 || ufw allow 80,443/tcp >/dev/null 2>&1 || true
fi
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --add-service=http --add-service=https >/dev/null 2>&1 || true
  firewall-cmd --reload >/dev/null 2>&1 || true
fi

SCHEME="http"
if [[ "$DOMAIN" != "_" && -n "$SSL_EMAIL" ]]; then
  log "در حال درخواست گواهی HTTPS برای ${DOMAIN}…"
  CERT_READY=1
  if [[ "$PKG" == "apt" ]]; then pkg_install certbot python3-certbot-nginx || CERT_READY=0;
  else pkg_install certbot python3-certbot-nginx || pkg_install certbot || CERT_READY=0; fi
  CERT_OK=0
  if [[ "$CERT_READY" == "1" ]]; then
    if [[ "$SSL_EMAIL" == "none" ]]; then
      certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email --redirect && CERT_OK=1 || true
    else
      certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "$SSL_EMAIL" --redirect && CERT_OK=1 || true
    fi
  fi
  if [[ "$CERT_OK" == "1" ]]; then
    SCHEME="https"; ok "HTTPS فعال شد: https://${DOMAIN}"
  else
    warn "گواهی هنوز صادر نشد؛ مطمئن شو DNS دامنه به این سرور اشاره می‌کند و پورت‌های 80/443 باز هستند."
  fi
elif [[ "$DOMAIN" != "_" && -d "/etc/letsencrypt/live/${DOMAIN}" ]]; then
  SCHEME="https"
fi

sleep 1
if curl -fsS --max-time 4 "http://127.0.0.1:${API_PORT}/healthz" >/dev/null 2>&1; then ok "بررسی سلامت API موفق بود";
else warn "API پاسخ نداد؛ وضعیت را با systemctl status ${SERVICE_NAME} بررسی کن."; fi

if [[ ! -f "$SCRIPT_DIR/server/coinvexi-data/coinvexi-settings.json" ]] || grep -q '"adminPassHash": null' "$SCRIPT_DIR/server/coinvexi-data/coinvexi-settings.json"; then
  echo
  warn "کد راه‌اندازی یک‌بارمصرف پنل را محرمانه نگه دار: ${BOOTSTRAP_TOKEN}"
  warn "پس از ساخت رمز مدیریت، این کد دیگر برای راه‌اندازی قابل استفاده نیست."
fi

echo
ok "COINVEXI نصب شد → ${SCHEME}://${DOMAIN}/"
ok "پنل مدیریت → ${SCHEME}://${DOMAIN}/admin"
echo "${c_dim}فهرست محصولات و روش هماهنگی پرداخت را از پنل مدیریت تنظیم کن.${c_reset}"
echo "${c_dim}نسخه پشتیبان سفارش‌ها: ${SCRIPT_DIR}/server/coinvexi-data/${c_reset}"
