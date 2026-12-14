#!/bin/sh
set -eu
# Docker exec processes receive the original container environment, not the running process's.
unset PIBOT_BRAIN_PASSPHRASE PIBOT_BRAIN_PASSPHRASE_FILE PIBOT_RUNNER_PAIR_CODE PIBOT_RUNNER_PASSPHRASE
if [ -f /data/resident-key ]; then
  # Check liveness (the brain answers on its control socket); readiness is reported in JSON.
  exec pibot brain status --json --live --data /data
fi
if [ -f /data/runner-state.json ]; then
  exec pibot runner status --json --data-dir /data
fi
exit 1
