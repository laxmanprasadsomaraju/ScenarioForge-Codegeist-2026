#!/usr/bin/env bash
# Deploys a tested manifest variant without committing it over the shared root
# manifest.yml (so the committed tree has no manifest-dependent test failures).
# Usage: scripts/deploy-variant.sh manifests/<variant>.yml <environment>
# Needs explicit owner approval per environment (CLAUDE.md). Never runs `forge install`.
set -euo pipefail
variant="$1"; env="$2"
[ -f "$variant" ] || { echo "no such variant: $variant" >&2; exit 1; }
git diff --quiet -- manifest.yml || { echo "manifest.yml has local changes" >&2; exit 1; }
restore() { git checkout -- manifest.yml; npm run frontend:build >/dev/null 2>&1 || true; }
trap restore EXIT
cp "$variant" manifest.yml
npm run frontend:build            # the Settings scope list is read from the manifest being deployed
lint=$(forge lint -e "$env" 2>&1) || true; echo "$lint"
echo "$lint" | grep -q "([1-9][0-9]* error" && { echo "lint errors" >&2; exit 1; }
forge deploy -e "$env" --non-interactive "${@:3}"   # e.g. --approve MAJOR_VERSION_RULE (developer acknowledgement only; the site admin still consents)
