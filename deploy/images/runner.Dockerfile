# syntax=docker/dockerfile:1
# kaas-qa runner tools image: Node, Playwright Chromium and every external tool in src/modes/tool.ts, each pinned.
# Build from the repo root: docker build -f deploy/images/runner.Dockerfile -t kaas-qa-runner .
ARG NODE_VERSION=22
FROM node:${NODE_VERSION}-bookworm-slim

ARG PLAYWRIGHT_VERSION=1.49.1
ARG K6_VERSION=1.0.0
ARG HURL_VERSION=6.1.1
ARG SCHEMATHESIS_VERSION=3.39.15
ARG ZAP_VERSION=2.16.1
ARG PROMPTFOO_VERSION=0.100.0
ARG ODIFF_VERSION=2.6.1
ARG MAESTRO_VERSION=1.40.0
ARG MOBILE_MCP_VERSION=0.0.30

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PIPX_HOME=/opt/pipx PIPX_BIN_DIR=/usr/local/bin \
    ZAP_HOME=/zap

# System packages: a JRE for ZAP and Maestro, python and pipx for Schemathesis and ZAP's scripts.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libcurl4 libxml2 unzip tar gnupg default-jre-headless python3 python3-pip python3-venv pipx \
    && rm -rf /var/lib/apt/lists/*

# Playwright Chromium with its system libraries.
RUN npm install -g --no-audit --no-fund @playwright/test@${PLAYWRIGHT_VERSION} \
    && playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*

# k6 and hurl: static release binaries.
RUN curl -fsSL "https://github.com/grafana/k6/releases/download/v${K6_VERSION}/k6-v${K6_VERSION}-linux-amd64.tar.gz" \
      | tar -xz --strip-components=1 -C /usr/local/bin "k6-v${K6_VERSION}-linux-amd64/k6" \
    && curl -fsSL "https://github.com/Orange-OpenSource/hurl/releases/download/${HURL_VERSION}/hurl-${HURL_VERSION}-x86_64-unknown-linux-gnu.tar.gz" \
      | tar -xz --strip-components=2 -C /usr/local/bin "hurl-${HURL_VERSION}-x86_64-unknown-linux-gnu/bin/hurl" "hurl-${HURL_VERSION}-x86_64-unknown-linux-gnu/bin/hurlfmt" \
    && hurl --version

# Schemathesis (the `st` command).
RUN pipx install "schemathesis==${SCHEMATHESIS_VERSION}"

# ZAP baseline: the ZAP release plus its baseline script, which lives in the zaproxy repo at the same tag.
RUN mkdir -p /zap && curl -fsSL "https://github.com/zaproxy/zaproxy/releases/download/v${ZAP_VERSION}/ZAP_${ZAP_VERSION}_Linux.tar.gz" \
      | tar -xz --strip-components=1 -C /zap \
    && for f in zap-baseline.py zap_common.py; do curl -fsSL -o "/zap/$f" "https://raw.githubusercontent.com/zaproxy/zaproxy/v${ZAP_VERSION}/docker/$f"; done \
    && chmod +x /zap/zap-baseline.py \
    && pip3 install --break-system-packages --no-cache-dir zaproxy==0.4.0 \
    && ln -s /zap/zap-baseline.py /usr/local/bin/zap-baseline.py \
    && ln -s /zap/zap.sh /usr/local/bin/zap.sh

# promptfoo, odiff and mobile-mcp from npm.
RUN npm install -g --no-audit --no-fund promptfoo@${PROMPTFOO_VERSION} odiff-bin@${ODIFF_VERSION} @mobilenext/mobile-mcp@${MOBILE_MCP_VERSION} \
    && ln -sf "$(npm root -g)/@mobilenext/mobile-mcp/lib/index.js" /usr/local/bin/mobile-mcp \
    && chmod +x "$(npm root -g)/@mobilenext/mobile-mcp/lib/index.js"

# Maestro CLI.
RUN curl -fsSL -o /tmp/maestro.zip "https://github.com/mobile-dev-inc/maestro/releases/download/cli-${MAESTRO_VERSION}/maestro.zip" \
    && unzip -q /tmp/maestro.zip -d /opt && rm /tmp/maestro.zip \
    && ln -s /opt/maestro/bin/maestro /usr/local/bin/maestro

RUN mkdir -p /workspace && chown node:node /workspace
USER node
WORKDIR /workspace
