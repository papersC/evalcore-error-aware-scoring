#!/bin/bash
# Repairs the templates. Needs: EVALCORE = folder of the EvalCore source, NODE_PATH = its node_modules, CHROME = browser file.
# Usage: run_seeds.sh <templates> <output folder>. Stop it when enough templates have been accepted.
git clone --depth 1 https://github.com/learning-zone/website-templates "$1" 2>/dev/null
cd "$(dirname "$0")"; node normalise.js "$1" "$2"
