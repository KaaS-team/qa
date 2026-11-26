# syntax=docker/dockerfile:1
# kaas-qa image: dashboard and runner in one. Stage 1 builds, stage 2 is the slim runtime.
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src ./src
COPY schemas ./schemas
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY schemas ./schemas
COPY packs ./packs
# Browsers and their system libraries are installed once, as root, into a path the node user can read.
RUN node node_modules/@playwright/test/cli.js install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /workspace && chown node:node /workspace \
    && ln -s /app/dist/cli/bin.js /usr/local/bin/kaas-qa && chmod +x /app/dist/cli/bin.js
USER node
WORKDIR /workspace
EXPOSE 4410
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4410/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"]
ENTRYPOINT ["kaas-qa"]
CMD ["dashboard", "--host", "0.0.0.0", "--port", "4410", "--root", "/workspace"]
