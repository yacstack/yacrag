# Web app (TanStack Start): docker build -f docker/web.Dockerfile -t yacrag-web .
# The server output in .output/ is self-contained; it proxies /api/* to API_INTERNAL_URL.

FROM node:24-bookworm-slim AS build
RUN corepack enable
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile && pnpm --filter @yacrag/web build

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/apps/web/.output ./.output
ENV NODE_ENV=production PORT=3010 HOST=0.0.0.0
USER node
EXPOSE 3010
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", ".output/server/index.mjs"]
