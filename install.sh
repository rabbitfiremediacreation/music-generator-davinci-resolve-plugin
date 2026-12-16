#!/bin/bash
# Installiert die Leiste "Music Generator" als Workflow Integration in DaVinci Resolve Studio.
# Danach Resolve neu starten: Workspace → Workflow Integrations → Music Generator.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/plugin/com.rabbitfire.musicgenerator"
ROOT="/Library/Application Support/Blackmagic Design/DaVinci Resolve"
DEST="$ROOT/Workflow Integration Plugins/com.rabbitfire.musicgenerator"
NODE="$ROOT/Developer/Workflow Integrations/Examples/SamplePlugin/WorkflowIntegration.node"

[ -f "$NODE" ] || { echo "WorkflowIntegration.node nicht gefunden: $NODE" >&2; exit 1; }
mkdir -p "$DEST"
rsync -a --delete --exclude WorkflowIntegration.node "$SRC/" "$DEST/"
cp "$NODE" "$DEST/WorkflowIntegration.node"
echo "Installiert: $DEST"
echo "Resolve neu starten, dann Workspace → Workflow Integrations → Music Generator."
