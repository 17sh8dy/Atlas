#!/usr/bin/env bash
S="C:/Users/Brandon/AppData/Local/Temp/claude/417a39528190fc81/615d42e4-c076-4dc1-bbc3-76acdb5d5335/scratchpad"
OUT=D:/Dev/Atlas/docs/prototypes/small-models-2026-11-28
cd /d/Dev/Atlas/packages/engine || exit 1
NEW="qwen3.5:4b-text-research qwen3.5:2b-text-research lfm3:1.7b-research"
rm -f "$S/stop"; pwsh -NoProfile -File "$S/sample.ps1" -Out "$OUT/samples.csv" -StopFile "$S/stop" &
node "$S/proxy.mjs" 11500 gpu "$OUT/calls-gpu.jsonl" & P1=$!
node "$S/proxy.mjs" 11504 cpu4 "$OUT/calls-cpu4.jsonl" & P2=$!
sleep 2
mark(){ echo "$(date +%s%3N),$*" >> "$OUT/phases.csv"; echo "### $(date +%T) $*"; }
bench(){ mark "bench $*"; env ATLAS_BENCH_OLLAMA=http://127.0.0.1:11500 ATLAS_BENCH_OUT=$OUT/intent/ ATLAS_BENCH_PHASE=model ATLAS_BENCH_RETRIEVER=emb:embeddinggemma "$@" npx vitest run test/bench/intent-bench.test.ts 2>&1 | grep -E "done|rror|FAIL" ; }
ev(){ port=$1; prof=$2; m=$3; n=$4; f="$OUT/eval/$(echo $m | tr ':/' '__')-$prof-$n"; [ -f "$f.json" ] && return; for x in $(curl -s localhost:11434/api/ps | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).models.map(m=>m.name).join(' ')))"); do curl -s localhost:11434/api/generate -d "{\"model\":\"$x\",\"keep_alive\":0}" >/dev/null; done; sleep 3; mark "eval $prof $m $n"; env ATLAS_EVAL_OLLAMA=http://127.0.0.1:$port ATLAS_EVAL_MODEL=$m ATLAS_EVAL_OUT=$f.json npx vitest run test/eval/eval.test.ts -t "every task" > "$f.log" 2>&1; grep -E "dev|held|MODEL-ERR|model errors" "$f.log" | grep -vE "^[✓✕]" | tail -6; }
C=$(echo $NEW | tr ' ' ',')
bench ATLAS_BENCH_MODELS=$C ATLAS_BENCH_SET=dev
bench ATLAS_BENCH_MODELS=$C,qwen3.5:9b ATLAS_BENCH_SET=heldout
bench ATLAS_BENCH_MODELS=$C,qwen3:1.7b,llama3.2:3b,qwen3:4b,qwen3.5:9b ATLAS_BENCH_SET=cpu ATLAS_BENCH_PROFILE=cpu4
for n in 1 2 3; do for m in $NEW; do ev 11500 gpu $m $n; done; done
for m in qwen3.5:9b qwen3:4b llama3.2:3b qwen3:1.7b; do ev 11500 gpu $m 1; done
mark "cpu evals"
for m in lfm3:1.7b-research qwen3.5:2b-text-research qwen3.5:4b-text-research; do ev 11504 cpu4 $m 1; done
mark DONE; touch "$S/stop"; kill $P1 $P2
