#!/bin/bash
# Graphify : construit le graphe du code au démarrage d'une session Claude Code.
# - Session cloud (Claude Code sur le web) : installe graphify s'il manque.
# - Sur un ordinateur : ne fait rien tant que graphify n'est pas installé
#   (uv tool install graphifyy), puis met le graphe à jour à chaque session.
# Le graphe (graphify-out/) n'est pas versionné : il est reconstruit ici,
# en local, sans appel à un modèle (analyse AST, quelques secondes).
set -uo pipefail

GRAPHIFY_VERSION="0.9.123"
export PATH="$HOME/.local/bin:$PATH"
export GRAPHIFY_NO_CTA=1 GRAPHIFY_NO_TIPS=1

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 0

if ! command -v graphify >/dev/null 2>&1; then
  if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
    exit 0
  fi
  if command -v uv >/dev/null 2>&1; then
    uv tool install "graphifyy==$GRAPHIFY_VERSION" >/dev/null 2>&1
  elif command -v pipx >/dev/null 2>&1; then
    pipx install "graphifyy==$GRAPHIFY_VERSION" >/dev/null 2>&1
  else
    python3 -m pip install --user "graphifyy==$GRAPHIFY_VERSION" >/dev/null 2>&1
  fi
  command -v graphify >/dev/null 2>&1 || exit 0
fi

if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$CLAUDE_ENV_FILE"
fi

# Mise à jour du graphe (incrémentale grâce au cache dans graphify-out/).
timeout 120 graphify update . >/dev/null 2>&1 || true
exit 0
