# One image per Node app: docker build -f docker/app.Dockerfile --build-arg APP=api -t yacrag-api .
# APP = api | worker | mcp. --build-arg YACRAG_WITHOUT_EE=1 leaves out ee/ (SharePoint, Entra sign-in). The bundle contains every dependency, so the runtime image has no node_modules.

FROM node:24-bookworm-slim AS build
ARG APP
# Commit for build-info.json; without it the script reads .git from the build context.
ARG SOURCE_COMMIT
ARG YACRAG_WITHOUT_EE
RUN corepack enable
WORKDIR /src
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/mcp/package.json apps/mcp/
COPY apps/sync-agent/package.json apps/sync-agent/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/core/package.json packages/core/
COPY packages/db-rag/package.json packages/db-rag/
COPY packages/db-app/package.json packages/db-app/
COPY packages/auth/package.json packages/auth/
COPY packages/connectors/package.json packages/connectors/
COPY packages/services/package.json packages/services/
# The pattern lets the build go on when the folder was removed.
COPY e[e]/package.json ee/
RUN pnpm install --frozen-lockfile
COPY . .
RUN cd apps/${APP} && node ../../scripts/build-app.mjs && node ../../scripts/build-info.mjs dist

FROM node:24-bookworm-slim
ARG APP
# git for the Git connector (worker); tini as PID 1 for clean signal handling.
RUN apt-get update \
  && apt-get install -y --no-install-recommends tini ca-certificates $( [ "$APP" = "worker" ] && echo git ) \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/apps/${APP}/dist/ ./
# Platform documentation; the API imports it into the wiki at start (DOCS_WIKI_DIR).
COPY --from=build /src/docs/kb/ ./docs/kb/
ENV NODE_ENV=production
USER node
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "--enable-source-maps", "main.js"]
