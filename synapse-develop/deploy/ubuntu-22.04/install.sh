#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

readonly INSTALL_ROOT="/opt/matrix-synapse"
readonly COMPOSE_PROJECT="matrix-synapse"

usage() {
    cat <<'USAGE'
Usage: sudo bash deploy/ubuntu-22.04/install.sh <public-domain>

Example:
  sudo bash deploy/ubuntu-22.04/install.sh example.org

The domain becomes the immutable Matrix server name and must already point to
this server. TCP ports 80 and 443 must be reachable from the internet.
USAGE
}

die() {
    printf 'ERROR: %s\n' "$*" >&2
    exit 1
}

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
    usage
    exit 0
fi
if (( $# != 1 )); then
    usage >&2
    exit 2
fi

if (( EUID != 0 )); then
    die "Run this installer with sudo, for example: sudo bash $0 example.org"
fi

if [[ ! -r /etc/os-release ]]; then
    die "Cannot identify the operating system. This installer supports Ubuntu 22.04 only."
fi
# shellcheck disable=SC1091
. /etc/os-release
if [[ "${ID:-}" != "ubuntu" || "${VERSION_ID:-}" != "22.04" ]]; then
    die "This installer supports Ubuntu 22.04 only (detected ${PRETTY_NAME:-unknown})."
fi

domain="${1,,}"
domain_regex='^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
if (( ${#domain} > 253 )) || [[ ! "$domain" =~ $domain_regex ]] || [[ ! "$domain" =~ [A-Za-z] ]]; then
    die "Use a public DNS hostname such as example.org (IP addresses and localhost are not supported)."
fi

source_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)"
if [[ ! -f "$source_root/pyproject.toml" || ! -f "$source_root/docker/Dockerfile" ]]; then
    die "Could not find the extracted Synapse source tree. Run this script from deploy/ubuntu-22.04 inside synapse-develop."
fi
source_version="$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$source_root/pyproject.toml" | head -n 1)"
if [[ -z "$source_version" || ! "$source_version" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
    die "Could not read a valid Synapse version from pyproject.toml."
fi

if [[ "$source_root" != "$INSTALL_ROOT" ]]; then
    if [[ -f "$INSTALL_ROOT/pyproject.toml" ]]; then
        installed_version="$(sed -n 's/^version = "\([^"]*\)"/\1/p' "$INSTALL_ROOT/pyproject.toml" | head -n 1)"
        if [[ "$installed_version" != "$source_version" ]]; then
            die "An installation of source version ${installed_version:-unknown} already exists at $INSTALL_ROOT. Back it up and follow the upgrade procedure instead of overwriting it."
        fi
        printf 'Using the existing source tree at %s.\n' "$INSTALL_ROOT"
    else
        if [[ -e "$INSTALL_ROOT" && ! -d "$INSTALL_ROOT" ]]; then
            die "$INSTALL_ROOT exists and is not a directory."
        fi
        if [[ -d "$INSTALL_ROOT" ]] && [[ -n "$(find "$INSTALL_ROOT" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then
            die "$INSTALL_ROOT exists and is not empty; refusing to overwrite it."
        fi
        install -d -m 0755 "$INSTALL_ROOT"
        cp -a "$source_root/." "$INSTALL_ROOT/"
        printf 'Copied Synapse source to %s.\n' "$INSTALL_ROOT"
    fi
fi

source_root="$INSTALL_ROOT"
deploy_dir="$source_root/deploy/ubuntu-22.04"
if [[ ! -f "$deploy_dir/compose.yaml" || ! -f "$deploy_dir/Caddyfile" || ! -f "$deploy_dir/configure.py" ]]; then
    die "Deployment files are missing from $deploy_dir."
fi

install_docker() {
    if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
        systemctl enable --now docker || die "Could not start Docker with systemd."
        docker info >/dev/null 2>&1 || die "Docker is installed, but the daemon is not responding."
        return
    fi

    if command -v docker >/dev/null 2>&1; then
        die "Docker is installed without the Compose v2 plugin. Install Docker Engine and docker-compose-plugin, then rerun this script."
    fi

    printf '%s\n' "Installing Docker Engine, Buildx, and Compose from Docker's signed Ubuntu repository..."
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl gnupg
    install -m 0755 -d /etc/apt/keyrings

    local key_tmp
    key_tmp="$(mktemp)"
    if ! curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o "$key_tmp"; then
        rm -f "$key_tmp"
        die "Could not download Docker's repository key."
    fi
    gpg --dearmor --yes --output /etc/apt/keyrings/docker.gpg "$key_tmp"
    rm -f "$key_tmp"
    chmod a+r /etc/apt/keyrings/docker.gpg

    local architecture codename
    architecture="$(dpkg --print-architecture)"
    case "$architecture" in
        amd64|arm64) ;;
        *) die "Docker source installation is configured for amd64 and arm64, not $architecture." ;;
    esac
    codename="${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}"
    [[ -n "$codename" ]] || die "Could not determine the Ubuntu release codename."
    printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu %s stable\n' \
        "$architecture" "$codename" > /etc/apt/sources.list.d/docker.list

    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y \
        docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    systemctl enable --now docker || die "Could not start Docker with systemd."
    docker info >/dev/null 2>&1 || die "Docker was installed, but the daemon is not responding."
}

install_docker
export DOCKER_BUILDKIT=1

compose() {
    docker compose \
        --project-name "$COMPOSE_PROJECT" \
        --env-file "$deploy_dir/.env" \
        --file "$deploy_dir/compose.yaml" \
        "$@"
}

env_file="$deploy_dir/.env"
if [[ -L "$env_file" ]]; then
    die "$env_file is a symlink; refusing to write secrets through it."
fi

dotenv_value() {
    local key="$1"
    awk -F= -v wanted="$key" '$1 == wanted { sub(/^[^=]*=/, ""); print; exit }' "$env_file"
}

if [[ -e "$env_file" ]]; then
    saved_domain="$(dotenv_value DOMAIN)"
    saved_password="$(dotenv_value POSTGRES_PASSWORD)"
    saved_version="$(dotenv_value SYNAPSE_VERSION)"
    [[ "$saved_domain" == "$domain" ]] || die "The stored Matrix server name differs from $domain. A server name cannot be changed after initialization."
    [[ "$saved_version" == "$source_version" ]] || die "The installed source version ($saved_version) differs from this checkout ($source_version). Back up and follow the Synapse upgrade procedure."
    [[ "$saved_password" =~ ^[a-fA-F0-9]{64}$ ]] || die "POSTGRES_PASSWORD is missing or malformed in $env_file; restore the original secret rather than generating a new one."
    chmod 0600 "$env_file"
else
    for volume in matrix-synapse-postgres matrix-synapse-data matrix-synapse-caddy-data; do
        if docker volume inspect "$volume" >/dev/null 2>&1; then
            die "Docker volume $volume already exists but $env_file is missing. Restore the original .env before continuing."
        fi
    done
    db_password="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
    [[ "$db_password" =~ ^[a-f0-9]{64}$ ]] || die "Could not generate the PostgreSQL password."
    install -d -m 0755 "$deploy_dir"
    printf 'DOMAIN=%s\nSYNAPSE_VERSION=%s\nPOSTGRES_PASSWORD=%s\n' \
        "$domain" "$source_version" "$db_password" > "$env_file"
    chmod 0600 "$env_file"
fi

compose config --quiet
printf '\nBuilding the Synapse image from the extracted source. The first build can take several minutes.\n'
compose build synapse
compose up -d db

if compose run --rm --no-deps --entrypoint /bin/sh synapse -c 'test -s /data/homeserver.yaml'; then
    printf 'Existing homeserver configuration found; keeping it.\n'
else
    printf 'Generating the initial homeserver configuration and PostgreSQL settings.\n'
    compose run --rm synapse migrate_config
fi

configure_output="$(compose run --rm --no-deps --user 991:991 --entrypoint python synapse /docker-configure.py)"
printf '%s\n' "$configure_output"
if grep -qx 'CONFIG_UPDATED=1' <<<"$configure_output"; then
    compose up -d --force-recreate synapse caddy
else
    compose up -d
fi

printf 'Waiting for Synapse health check...\n'
healthy=0
for _ in {1..60}; do
    if compose exec -T synapse curl -fsS http://127.0.0.1:8008/health >/dev/null 2>&1; then
        healthy=1
        break
    fi
    sleep 2
done
if (( healthy == 0 )); then
    compose logs --tail=100 synapse >&2 || true
    die "Synapse did not become healthy. Check the logs with: cd $deploy_dir && docker compose logs -f synapse"
fi

cat <<EOF

Synapse is running.
  Homeserver: https://$domain
  Server name: $domain
  Source: $INSTALL_ROOT
  Deployment files: $deploy_dir

Create your first account (the command will ask for a password and admin status):
  cd $deploy_dir
  docker compose exec synapse register_new_matrix_user -c /data/homeserver.yaml http://localhost:8008

Ensure the domain resolves to this server and TCP ports 80/443 are open. Caddy may need a short time to obtain its HTTPS certificate.
EOF
