FROM debian:trixie-slim AS extract
ARG TARGETARCH
# Release artifacts contain their own Node runtime and the target's native dependencies.
COPY dist/resident/PiBot-Resident-*-linux-*.tar.gz /tmp/packages/
RUN case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac \
    && mkdir -p /opt/pibot \
    && tar -xzf /tmp/packages/PiBot-Resident-*-linux-${arch}.tar.gz --strip-components=1 -C /opt/pibot

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      bubblewrap socat git ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 pibot \
    && useradd --uid 10001 --gid 10001 --home-dir /home/pibot --create-home pibot \
    && install -d -m 0700 -o pibot -g pibot /data
COPY --from=extract /opt/pibot /opt/pibot
RUN ln -s /opt/pibot/pibot /usr/local/bin/pibot

ENV PIBOT_BRAIN_DATA_DIR=/data
USER pibot
WORKDIR /home/pibot
VOLUME ["/data"]
HEALTHCHECK --interval=60s --timeout=45s --start-period=90s --retries=3 CMD ["pibot", "brain", "status", "--json"]
ENTRYPOINT ["pibot", "brain", "serve", "--data", "/data"]
