#!/bin/sh
set -eu
umask 077

# PIDs in different containers are not comparable. Hold a volume-scoped kernel lock
# for the lifetime of the foreground owner, in addition to the CLI's own data lock.

case "${1:-brain}" in
  runner)
    unset PIBOT_BRAIN_PASSPHRASE PIBOT_BRAIN_PASSPHRASE_FILE
    if [ "$#" -eq 1 ]; then
      exec flock --nonblock --no-fork /data/.container-owner.lock /opt/pibot-runner/pibot runner start --container --data-dir /data
    fi
    exec /opt/pibot-runner/pibot "$@"
    ;;
  brain)
    unset PIBOT_RUNNER_PAIR_CODE PIBOT_RUNNER_PASSPHRASE
    if [ "$#" -le 1 ]; then
      exec flock --nonblock --no-fork /data/.container-owner.lock /opt/pibot/pibot brain serve --container --data /data
    fi
    exec /opt/pibot/pibot "$@"
    ;;
  *)
    unset PIBOT_RUNNER_PAIR_CODE PIBOT_RUNNER_PASSPHRASE
    exec /opt/pibot/pibot "$@"
    ;;
esac
