#!/usr/bin/env bash
set -euo pipefail

# FrameGate GCP GPU Provisioning Helper
# Usage: ./infra/setup-gcp.sh <GCP_PROJECT_ID> [REGION]

PROJECT_ID="${1:-}"
REGION="${2:-europe-west4}"
SA_NAME="framegate-forge-dispatcher"

if [[ -z "${PROJECT_ID}" ]]; then
  echo "Użycie: $0 <GCP_PROJECT_ID> [REGION, domyślnie europe-west4]"
  exit 1
fi

echo "==> [1/4] Włączanie wymaganych API na projekcie ${PROJECT_ID}..."
gcloud services enable \
  compute.googleapis.com \
  artifactregistry.googleapis.com \
  iam.googleapis.com \
  --project="${PROJECT_ID}"

echo "==> [2/4] Tworzenie konta Service Account (${SA_NAME}) dla aplikacji Forge..."
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
if ! gcloud iam service-accounts describe "${SA_EMAIL}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud iam service-accounts create "${SA_NAME}" \
    --display-name="FrameGate Forge GPU Dispatcher" \
    --project="${PROJECT_ID}"
fi

echo "==> [3/4] Nadawanie minimalnych ról IAM (Compute Instance Admin v1 + Service Account User)..."
gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/compute.instanceAdmin.v1" \
  --quiet >/dev/null

gcloud projects add-iam-policy-binding "${PROJECT_ID}" \
  --member="serviceAccount:${SA_EMAIL}" \
  --role="roles/iam.serviceAccountUser" \
  --quiet >/dev/null

KEY_FILE="gcp-key-${PROJECT_ID}.json"
echo "==> [4/4] Generowanie klucza JSON do wklejenia w Jira -> Apps -> FrameGate GPU Configuration..."
gcloud iam service-accounts keys create "${KEY_FILE}" \
  --iam-account="${SA_EMAIL}" \
  --project="${PROJECT_ID}"

echo ""
echo "Gotowe! Klucz zapisano w ${KEY_FILE} (jest dodany do .gitignore — nie trafi do Gita)."
echo "Wklej zawartość pliku ${KEY_FILE} w ustawieniach aplikacji FrameGate w Jirze."
