#!/bin/sh
set -eu
umask 077

fail() {
  printf '%s\n' "$@" >&2
  exit 78
}

if [ "${PIBOT_DATA_DIR:-/data}" != /data ] || [ "${PIBOT_BRAIN_DATA_DIR:-/data}" != /data ]; then
  fail 'PIBOT_DATA_DIR 和 PIBOT_BRAIN_DATA_DIR 在容器中只能设为 /data。' \
    'In the container, PIBOT_DATA_DIR and PIBOT_BRAIN_DATA_DIR must be /data.'
fi

prepare_service() {
  if [ -L /data ] || [ ! -d /data ] || [ "$(/usr/bin/stat -c '%u:%a' /data)" != "$(/usr/bin/id -u):700" ]; then
    fail '请将私有数据卷挂载到 /data，目录须归容器运行用户所有，权限为 0700。' \
      'Mount a private volume at /data, owned by the container user with mode 0700.'
  fi

  # Mounting /proc in a fresh PID namespace exercises Docker's system path masks.
  if ! /usr/bin/env -i /usr/bin/timeout -k 2s 10s /usr/bin/bwrap \
    --unshare-user --unshare-pid --unshare-net \
    --die-with-parent --ro-bind / / --dev /dev --proc /proc -- /bin/true >/dev/null 2>&1; then
    fail '命令隔离无法启动。请用部署示例中的容器安全选项重新创建容器（包括 systempaths=unconfined）。' \
      'Command isolation could not start. Recreate this container with the security options in the deployment example, including --security-opt systempaths=unconfined.'
  fi

  lock=/data/.container-owner.lock
  if [ -L "$lock" ] || { [ -e "$lock" ] && [ ! -f "$lock" ]; }; then
    fail '数据卷的占用锁无效。请检查 /data 的挂载和权限。' \
      'The data volume lock is invalid. Check the /data mount and permissions.'
  fi
  # An inherited file description keeps the kernel lock through exec and proves ownership to
  # the service. Unlike PIDs, it is valid across restarts and PID namespaces.
  exec 9<>"$lock"
  if ! /usr/bin/flock --nonblock 9; then
    fail '无法锁定数据卷。请确认没有其他 Pi Bot 容器正在使用它，再检查 /data 的权限。' \
      'Could not lock the data volume. Check for another Pi Bot container using it and verify /data permissions.'
  fi
}

case "${1:-brain}" in
  runner)
    unset PIBOT_BRAIN_PASSPHRASE PIBOT_BRAIN_PASSPHRASE_FILE
    export PIBOT_DATA_DIR=/data
    if [ "$#" -eq 1 ]; then
      prepare_service
      exec /opt/pibot-runner/pibot runner start --container
    fi
    if [ "$2" = start ]; then
      shift 2
      prepare_service
      for option do
        if [ "$option" = --container ]; then
          exec /opt/pibot-runner/pibot runner start "$@"
        fi
      done
      exec /opt/pibot-runner/pibot runner start --container "$@"
    fi
    exec /opt/pibot-runner/pibot "$@"
    ;;
  brain)
    unset PIBOT_RUNNER_PAIR_CODE PIBOT_RUNNER_PASSPHRASE PIBOT_DATA_DIR
    export PIBOT_BRAIN_DATA_DIR=/data
    if [ "$#" -le 1 ]; then
      prepare_service
      exec /opt/pibot/pibot brain serve --container --data /data
    fi
    if [ "$2" = serve ]; then
      shift 2
      prepare_service
      exec /opt/pibot/pibot brain serve --container "$@"
    fi
    exec /opt/pibot/pibot "$@"
    ;;
  *)
    unset PIBOT_RUNNER_PAIR_CODE PIBOT_RUNNER_PASSPHRASE
    exec /opt/pibot/pibot "$@"
    ;;
esac
