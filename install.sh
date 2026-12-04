#!/bin/bash
# Install the keepalive plugin into the current codespace's opencode.
# Usage: curl -fsSL <raw-url>/install.sh | bash
set -e
REPO_RAW="${1:-https://raw.githubusercontent.com/opengitcode-app/opencode-github-codespace-keepalive/main}"
DIR="$HOME/.config/opencode/plugins"   # global: applies to every project
mkdir -p "$DIR"
curl -fsSL "$REPO_RAW/plugins/keepalive.js" -o "$DIR/keepalive.js"
echo "keepalive plugin installed to $DIR/keepalive.js"
echo "Restart opencode to load it. Enable per workspace by creating:"
echo "  mkdir -p /workspaces/.opencode-persistent && touch /workspaces/.opencode-persistent/keepalive.enabled"
