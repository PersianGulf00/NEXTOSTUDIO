#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
    printf 'Usage: sudo bash install-ubuntu-22.04.sh <public-domain>\n'
    printf 'Example: sudo bash install-ubuntu-22.04.sh example.org\n'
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
    die "Run this installer with sudo."
fi

if [[ ! -r /etc/os-release ]]; then
    die "Cannot identify the operating system; Ubuntu 22.04 is required."
fi
# shellcheck disable=SC1091
. /etc/os-release
if [[ "${ID:-}" != "ubuntu" || "${VERSION_ID:-}" != "22.04" ]]; then
    die "Ubuntu 22.04 is required (detected ${PRETTY_NAME:-unknown})."
fi

domain="${1,,}"
domain_regex='^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
if (( ${#domain} > 253 )) || [[ ! "$domain" =~ $domain_regex ]] || [[ ! "$domain" =~ [A-Za-z] ]]; then
    die "Use a public DNS hostname such as example.org; IP addresses and localhost are not supported."
fi

if ! command -v curl >/dev/null 2>&1; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y ca-certificates curl
fi
command -v tar >/dev/null 2>&1 || die "The tar utility is required."
command -v find >/dev/null 2>&1 || die "The find utility is required."

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
archive_url="https://codeload.github.com/PersianGulf00/NEXTOSTUDIO/tar.gz/refs/heads/arena/74ed4f06-nextostudio"
printf 'Downloading the public Synapse deployment bundle...\n'
curl --fail --location --silent --show-error --retry 3 "$archive_url" -o "$tmp_dir/source.tar.gz"
tar -xzf "$tmp_dir/source.tar.gz" -C "$tmp_dir"

pyproject="$(find "$tmp_dir" -type f -path '*/synapse-develop/pyproject.toml' -print -quit)"
[[ -n "$pyproject" ]] || die "The GitHub archive did not contain synapse-develop/pyproject.toml."
source_root="${pyproject%/pyproject.toml}"
[[ -f "$source_root/deploy/ubuntu-22.04/install.sh" ]] || die "The Ubuntu 22.04 installer is missing from the downloaded source."

bash "$source_root/deploy/ubuntu-22.04/install.sh" "$domain"
