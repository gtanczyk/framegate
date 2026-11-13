#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# FrameGate — Jednokomendowy skrypt wdrożenia Atlassian Forge (bez GitHub Actions)
# Użycie:
#   export FORGE_EMAIL="twoj-email@domena.pl"
#   export FORGE_API_TOKEN="twoj-token-atlassian"
#   ./infra/deploy-forge.sh [tanczyk-26.atlassian.net] [--with-rovo-demo]
# ==============================================================================

TARGET_SITE="${1:-tanczyk-26.atlassian.net}"
WITH_ROVO_DEMO="${2:-}"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR="${ROOT_DIR}/forge-app"

if [[ -z "${FORGE_EMAIL:-}" || -z "${FORGE_API_TOKEN:-}" ]]; then
  echo "❌ Ustaw zmienne środowiskowe przed uruchomieniem:"
  echo "   export FORGE_EMAIL=\"twoj-email@example.com\""
  echo "   export FORGE_API_TOKEN=\"twoj-api-token\""
  exit 1
fi

FORGE_CMD="npx --yes @forge/cli@15"

echo "▶ [1/5] Budowanie Custom UI i sprawdzanie typów FrameGate..."
npm --prefix "${APP_DIR}" install --no-audit --no-fund
npm --prefix "${APP_DIR}" run build:ui
npm --prefix "${APP_DIR}" run typecheck
npm --prefix "${APP_DIR}" test

cd "${APP_DIR}"
${FORGE_CMD} settings set usage-analytics false >/dev/null 2>&1 || true

echo "▶ [2/5] Sprawdzanie / rejestracja identyfikatora app.id w manifest.yml..."
if grep -q "00000000-0000-0000-0000-000000000000" manifest.yml; then
  DEV_SPACE_ID=$(${FORGE_CMD} developer-spaces list --json 2>/dev/null | node -e '
    try {
      const raw = require("fs").readFileSync(0, "utf8");
      const start = raw.indexOf("[");
      const arr = start >= 0 ? JSON.parse(raw.slice(start)) : [];
      process.stdout.write(Array.isArray(arr) && arr[0]?.id ? arr[0].id : "");
    } catch {
      process.stdout.write("");
    }
  ' || true)

  if [[ -n "${DEV_SPACE_ID}" ]]; then
    echo "   Wykryto Developer Space ID: ${DEV_SPACE_ID}"
    ${FORGE_CMD} register --personal --developer-space-id "${DEV_SPACE_ID}" --accept-terms "FrameGate GPU Verifier"
  else
    ${FORGE_CMD} register --personal --accept-terms "FrameGate GPU Verifier"
  fi

  echo "   Zapisywanie wygenerowanego app.id do git..."
  git add manifest.yml
  git commit -m "chore(forge): persist registered FrameGate app.id" || true
  git push origin HEAD || echo "⚠️ Nie udało się wypchnąć manifest.yml — wypchnij ręcznie git push."
else
  echo "   Aplikacja posiada już zarejestrowane app.id."
fi

# Planner intencji działa na Claude Managed Agents: klucz jest wymagany.
if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
  ${FORGE_CMD} variables set --encrypt -e development ANTHROPIC_API_KEY "${ANTHROPIC_API_KEY}"
else
  echo "⚠️ ANTHROPIC_API_KEY nie jest ustawiony w tym shellu. Jeśli zmienna Forge nie została ustawiona wcześniej,"
  echo "   aplikacja odrzuci każdy run. Ustaw: export ANTHROPIC_API_KEY=... i uruchom ponownie."
fi

echo "▶ [3/5] Wdrażanie aplikacji do chmury Atlassian Forge (development)..."
${FORGE_CMD} deploy --non-interactive -e development

echo "▶ [4/5] Instalacja / aktualizacja na ${TARGET_SITE}..."
${FORGE_CMD} install --non-interactive --confirm-scopes --site "${TARGET_SITE}" --product jira -e development \
  || ${FORGE_CMD} install --upgrade --non-interactive --confirm-scopes --site "${TARGET_SITE}" --product jira -e development

${FORGE_CMD} install --non-interactive --confirm-scopes --site "${TARGET_SITE}" --product confluence -e development \
  || ${FORGE_CMD} install --upgrade --non-interactive --confirm-scopes --site "${TARGET_SITE}" --product confluence -e development \
  || echo "ℹ️ Confluence pominięte (brak produktu na instancji lub już zainstalowane)."

if [[ "${WITH_ROVO_DEMO}" == "--with-rovo-demo" ]]; then
  echo "▶ [5/5] Tworzenie i instalacja na 90-dniowym Demo Site z Rovo..."
  ${FORGE_CMD} site provision || true
  ${FORGE_CMD} install --demo-site --non-interactive --confirm-scopes --product jira -e development \
    || ${FORGE_CMD} install --demo-site --upgrade --non-interactive --confirm-scopes --product jira -e development || true
else
  echo "▶ [5/5] Gotowe! (Aby utworzyć również Demo Site z Rovo, dodaj flagę --with-rovo-demo)"
fi

echo "✅ FrameGate został wdrożony na https://${TARGET_SITE} !"
