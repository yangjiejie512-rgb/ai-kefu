FROM node:24-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
WORKDIR /opt/deps
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY runner.mjs /opt/code-repair/runner.mjs
RUN chmod -R a-w /opt/deps /opt/code-repair
WORKDIR /work
ENTRYPOINT ["node", "/opt/code-repair/runner.mjs"]
