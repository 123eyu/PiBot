FROM debian:trixie-slim AS extract
ARG TARGETARCH
# Release artifacts contain their own Node runtime and the target's native dependencies.
COPY dist/resident/PiBot-Resident-*-linux-*.tar.gz /tmp/packages/
COPY dist/docker-runner/PiBot-Docker-Runner-linux-*.tar.gz /tmp/packages/
RUN case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
    && mkdir -p /opt/pibot /opt/pibot-runner \
    && tar -xzf /tmp/packages/PiBot-Resident-*-linux-${arch}.tar.gz --strip-components=1 -C /opt/pibot \
    && tar -xzf /tmp/packages/PiBot-Docker-Runner-linux-${arch}.tar.gz -C /opt/pibot-runner

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      bubblewrap socat git ca-certificates libstdc++6 libatomic1 procps util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 pibot \
    && useradd --uid 10001 --gid 10001 --home-dir /home/pibot --create-home pibot \
    && install -d -m 0700 -o pibot -g pibot /data /run/secrets/pibot
COPY --from=extract --chown=0:0 /opt/pibot /opt/pibot
COPY --from=extract --chown=0:0 /opt/pibot-runner /opt/pibot-runner
COPY --chmod=755 docker/resident/entrypoint.sh /usr/local/bin/pibot
COPY --chmod=755 docker/resident/healthcheck.sh /usr/local/bin/pibot-healthcheck

ENV PIBOT_BRAIN_DATA_DIR=/data PIBOT_DATA_DIR=/data
USER pibot
WORKDIR /home/pibot
VOLUME ["/data", "/run/secrets/pibot"]
HEALTHCHECK --interval=60s --timeout=45s --start-period=90s --retries=3 CMD ["pibot-healthcheck"]
ENTRYPOINT ["pibot"]
CMD ["brain"]
