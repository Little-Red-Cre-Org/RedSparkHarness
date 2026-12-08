#!/usr/bin/env bash
set -euo pipefail

sudo apt-get update -q
sudo apt-get install -yq pkg-config libx11-dev libxi-dev libxtst-dev libxkbcommon-dev libwayland-dev
