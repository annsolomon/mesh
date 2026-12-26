#!/usr/bin/env bash
# Puts this folder into a brand-new GitHub repository.
#
#   bash scripts/new-repo.sh                 → private repo named "nexa"
#   bash scripts/new-repo.sh my-name --public
#
# Uses the GitHub CLI (`gh`, already signed in inside Codespaces). Without it, prints the manual steps.
# Secrets never go in: .env files, keystores and demo credentials are ignored, and the script stops
# if one would be committed.
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${1:-nexa}"
VIS="--private"
[ "${2:-}" = "--public" ] && VIS="--public"

command -v git >/dev/null || { echo "git is required"; exit 1; }
if [ -d .git ] && git remote get-url origin >/dev/null 2>&1; then
  echo "This folder is already connected to $(git remote get-url origin)."
  echo "For a new repository, copy the folder first (without .git) and run this there:"
  echo "  mkdir ../$NAME && tar --exclude=.git --exclude=node_modules --exclude=.run -cf - . | tar -xf - -C ../$NAME && cd ../$NAME && bash scripts/new-repo.sh $NAME"
  exit 1
fi
if [ -z "$(git config user.name || true)" ] || [ -z "$(git config user.email || true)" ]; then
  echo "Set your git identity first:"
  echo '  git config --global user.name "Your Name"'
  echo '  git config --global user.email "you@example.com"'
  exit 1
fi

[ -d .git ] || git init -q -b main
chmod +x nexa.sh scripts/*.sh 2>/dev/null || true
git add -A
LEAKS=$(git diff --cached --name-only | grep -E '(^|/)\.env$|\.jks$|\.keystore$|keystore\.properties$|demo-credentials\.json$' || true)
if [ -n "$LEAKS" ]; then
  echo "Refusing to commit secrets:"; echo "$LEAKS"; git reset -q; exit 1
fi
git commit -qm "NEXA: civic platform with three AI levels, simulator and one-command verification" || echo "(nothing new to commit)"
echo "Committed $(git ls-files | wc -l | tr -d ' ') files."

if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  gh repo create "$NAME" $VIS --source=. --remote=origin --push
  echo ""
  echo "Done: $(gh repo view --json url -q .url)"
  echo "GitHub Actions will now run the backend tests, the full-system check and the APK build."
else
  echo ""
  echo "GitHub CLI not available or not signed in. Finish by hand:"
  echo "  1. Create an empty repository named $NAME on https://github.com/new (no README, no .gitignore)"
  echo "  2. git remote add origin https://github.com/<your-username>/$NAME.git"
  echo "  3. git push -u origin main"
fi
