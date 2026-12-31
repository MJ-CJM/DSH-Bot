FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
# The pinned base includes updates from the security archive. Resolve both
# repositories at the same date so development headers match the runtime.
RUN rm /etc/apt/sources.list.d/debian.sources \
 && echo 'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20261218T000000Z bookworm main' >/etc/apt/sources.list \
 && echo 'deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/20261218T000000Z bookworm-security main' >>/etc/apt/sources.list \
 && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 update \
 && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=30 install -y --no-install-recommends \
      bash bc bzip2 ca-certificates coreutils curl diffutils fd-find file findutils \
      gawk git grep gzip jq less make patch procps ripgrep rsync sed shellcheck \
      sqlite3 tar time tree unzip wget xxd xz-utils zip zstd \
      python3 python3-pip python3-venv python-is-python3 \
      build-essential cmake ninja-build pkg-config python3-dev \
      libffi-dev libsqlite3-dev libssl-dev zlib1g-dev \
 && ln -s /usr/bin/fdfind /usr/local/bin/fd \
 && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
    for entry in service:4100 install:4101 runner:4102; do \
      account="bot-${entry%:*}"; number="${entry#*:}"; \
      groupadd --gid "$number" "$account"; \
      useradd --no-log-init --no-create-home --home-dir /tmp --shell /usr/sbin/nologin \
        --uid "$number" --gid "$number" "$account"; \
    done
# Report only commands that passed the image check, never an arbitrary PATH listing.
RUN set -eu; \
    for tool in sh bash corepack node npm npx python python3 pip pip3 \
      git diff patch rsync find fd rg grep sed awk jq sqlite3 bc \
      file less tree xxd tar gzip bzip2 xz zstd zip unzip curl wget \
      ps timeout time sha256sum shellcheck make gcc g++ cmake ninja pkg-config; do \
      command -v "$tool" >/dev/null; printf '%s\n' "$tool"; \
    done >/opt/commands.txt
RUN install -o 4100 -g 4100 -m 0700 -d /vault && install -o 4101 -g 4101 -m 0755 -d /tools
COPY --chmod=0444 llm.json /opt/package.json
COPY --chmod=0555 service.mjs install.mjs runner.mjs /opt/computer/
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
WORKDIR /tmp
USER 4100:4100
ENTRYPOINT ["node"]
CMD ["/opt/computer/service.mjs"]
