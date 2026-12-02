#!/bin/sh
# Genera watch/Local.xcconfig (fuera de git) con la config web de Firebase que
# ya usa el frontend (frontend/.env.local) y, opcional, el equipo de firma.
# Uso: watch/scripts/configure.sh [TEAM_ID]
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
env_file="$here/../frontend/.env.local"
if [ ! -f "$env_file" ]; then
  echo "No existe $env_file: configurá primero el frontend de Eco." >&2
  exit 1
fi
read_var() { grep -E "^$1=" "$env_file" | head -n 1 | cut -d= -f2- | tr -d '"' ; }
api_key="$(read_var VITE_FIREBASE_API_KEY)"
project_id="$(read_var VITE_FIREBASE_PROJECT_ID)"
if [ -z "$api_key" ] || [ -z "$project_id" ]; then
  echo "Faltan VITE_FIREBASE_API_KEY o VITE_FIREBASE_PROJECT_ID en $env_file" >&2
  exit 1
fi
team="${1:-${ECO_WATCH_TEAM:-}}"
{
  echo "// Generado por watch/scripts/configure.sh. No se commitea."
  echo "ECO_FIREBASE_API_KEY = $api_key"
  echo "ECO_FIREBASE_PROJECT_ID = $project_id"
  if [ -n "$team" ]; then echo "DEVELOPMENT_TEAM = $team"; fi
} > "$here/Local.xcconfig"
echo "Listo: $here/Local.xcconfig"
