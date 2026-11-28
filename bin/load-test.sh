#!/usr/bin/env bash
# Loads every extension in ./extensions one at a time in a headless pi, then boots every
# llh profile, and reports OK/FAIL.
# A FAIL means the extension threw during load (syntax error, bad import, error in factory).
set -u
cd "$(dirname "$0")/.."
fail=0
for f in extensions/*.ts; do
  out=$(pi -e "./$f" --no-extensions --no-session --list-models ollama 2>&1)
  if [ $? -eq 0 ] && ! echo "$out" | grep -qiE "error|failed to load|exception"; then
    echo "OK   $f"
  else
    echo "FAIL $f"; echo "$out" | tail -15; fail=1
  fi
done
# Each profile boots through the llh launcher with all of its modules at once.
for prof in $(node --disable-warning=ExperimentalWarning -e 'console.log(Object.keys(require("./profiles.json").profiles).join(" "))'); do
  out=$(bin/llh "$prof" --list-models ollama 2>&1)
  if [ $? -eq 0 ] && ! echo "$out" | grep -qiE "error|failed to load|exception|skipped missing"; then
    echo "OK   profile $prof"
  else
    echo "FAIL profile $prof"; echo "$out" | tail -15; fail=1
  fi
done
exit $fail
