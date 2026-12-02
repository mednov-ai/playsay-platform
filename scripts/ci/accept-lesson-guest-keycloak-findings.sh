#!/bin/sh
# Owner decision of 2026-12-02 for hotfix 01.008.04 (anonymous lesson guests): accept only the
# three unresolved sqlite-libs findings of the pinned Keycloak 26.8.2-3 base image for the DEV
# build of develop and the numeric release candidate. CVE-2026-91403 is accepted only after Red
# Hat's ca-certificates trust-store fix is verified in this build's own package inventory.
# Production promotion still needs the owner's separate command. Expires 2026-12-16 UTC.
set -eu

[ "$#" = 3 ] && [ -s "$1" ] && [ -s "$2" ]
[ "${IMAGE_REPOSITORY:-}" = ghcr.io/mednov-ai/playsay-keycloak ]
[ "$(date -u +%Y%m%d)" -le 20261216 ]
case "${CI_BRANCH:-}:${DEPLOY_TO_DEV:-}:${DEPLOY_TO_PROD:-}:${SECURITY_SCAN_ONLY:-false}" in
  develop:true:false:false|release/01.008.04:false:true:false) ;;
  *) exit 1 ;;
esac
repo_git() { git -c safe.directory="$PWD" "$@"; }
[ "$(repo_git rev-parse HEAD)" = "${GIT_COMMIT:-}" ]
repo_git merge-base --is-ancestor d71009041b1efd159504651bc02b58c309cccfbe HEAD
# The reviewed component tree pins the base image digest and the patched server runtime.
[ "$(repo_git rev-parse HEAD:backend/keycloak-lesson-authenticator)" = f58cdfbb28fbbc30ae929a6725aac2c5f094a08c ]

convert() {
  trivy convert --config '' --ignorefile '' --format template --template "$1" --output "$2" "$3"
}
convert '{{range .}}{{if and (eq .Class "os-pkgs") (eq .Type "redhat")}}{{range .Packages}}{{if eq .Name "ca-certificates"}}{{printf "%s|%s|%s\n" .Version .Release .Arch}}{{end}}{{end}}{{end}}{{end}}' "$3.ca-rpm" "$1"
[ "$(cat "$3.ca-rpm")" = '2026.2.92_v9.0.319|90.3.el9_8|noarch' ]
convert "@$(dirname "$0")/classroom-keycloak-findings.tpl" "$3" "$2"
# Reject another severity, OS, version, duplicate row or additional finding.
awk -F '|' '
  BEGIN {
    accepted["CVE-2026-119373"]=accepted["CVE-2026-119379"]=accepted["CVE-2026-119586"]="sqlite-libs|3.34.1-11.el9_8"
    accepted["CVE-2026-91403"]="java-21-openjdk-headless|1:21.0.13.1.2-1.2.el9"
  }
  NF != 6 || $1 != "os-pkgs" || $2 != "redhat" || $3 != "HIGH" ||
    !($4 in accepted) || accepted[$4] != $5 "|" $6 || seen[$4]++ { bad=1 }
  END { if (bad || NR == 0) exit 1 }
' "$3"
