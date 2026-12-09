# Build context is the clean application root. Only named source paths are copied.
# Pin the base image digest in your reviewed production release.
FROM node:24-bookworm-slim AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY index.html vite.config.js ./
COPY src ./src
COPY shared ./shared
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /build/dist ./dist
COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node src ./src
COPY --chown=node:node deploy/cloud ./deploy/cloud
COPY --chown=node:node package.json ./package.json
USER node
# Linux host networking is required: index.mjs intentionally binds 127.0.0.1.
# Nginx runs on the same Linux host and is the sole public HTTPS entry point.
CMD ["sh", "-c", "node deploy/cloud/preflight.mjs && exec node server/index.mjs"]
