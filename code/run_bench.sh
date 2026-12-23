#!/bin/bash
# Runs the whole benchmark with two processes. Finished pages are skipped, so the script can be started again.
# Usage: run_bench.sh <templates> <repaired templates> <results folder>
W=$1; S=$2; R=$3; cd "$(dirname "$0")"
part() { p=$1
 node bench.js $W $S $R/main_$p.jsonl main $p 384 2 1
 node bench.js $W $S $R/shift_$p.jsonl shift $p 96 2 1
 node bench.js $W $S $R/check_$p.jsonl check $p 48 2 1
 node bench.js $W $S $R/repeat_$p.jsonl repeat $p 20 2 5; }
for p in 0 1; do part $p & done; wait
