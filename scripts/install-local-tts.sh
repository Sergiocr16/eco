#!/usr/bin/env bash
# Instala Piper en ~/.eco/piper para que la voz del reloj se genere en esta Mac
# (backend/src/local-tts.ts). Sin esto se usa el servidor de la tailnet.
set -euo pipefail
DIR="$HOME/.eco/piper"
VOICES=(
  "es/es_MX/claude/high/es_MX-claude-high"
  "es/es_ES/davefx/medium/es_ES-davefx-medium"
  "es/es_AR/daniela/high/es_AR-daniela-high"
)
mkdir -p "$DIR/voices"
[ -x "$DIR/venv/bin/python" ] || python3 -m venv "$DIR/venv"
"$DIR/venv/bin/pip" install -q --upgrade pip piper-tts
for v in "${VOICES[@]}"; do
  name="$(basename "$v")"
  for ext in onnx onnx.json; do
    [ -s "$DIR/voices/$name.$ext" ] || curl -sSfL -o "$DIR/voices/$name.$ext" \
      "https://huggingface.co/rhasspy/piper-voices/resolve/main/$v.$ext"
  done
done
echo "Piper listo en $DIR. Reiniciá Eco para que lo tome."
