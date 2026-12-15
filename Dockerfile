# syntax=docker/dockerfile:1

# Runtime image for the NestJS API, for the server (docs/DEPLOY.md). Build: docker compose build.
# Env vars come from compose at run time (/opt/backend/.env); nothing secret is baked in.
# Batch JSON (data/precomputed) is baked in: a new batch result means commit, rebuild, deploy.

# Pinned by digest (the multi-arch index), so a rebuild gets exactly the image that was checked.
# Dependabot (.github/dependabot.yml) opens a PR when a new digest or Node release appears. It only
# reads images written out on a FROM line (not an ARG), so the pin is this one stage and the stages
# below start from it. To update by hand:
#   docker buildx imagetools inspect node:26.13.0-bookworm-slim   (the Digest line)
# A new Node version here also goes into .nvmrc and package.json engines.
FROM node:26.15.0-bookworm-slim@sha256:4a5807762790d6e489c993634938788d597859e636be4c5219f4f3690119ba2f AS node-base

FROM node-base AS base
WORKDIR /app
# HUSKY=0: the prepare script would try to install git hooks, and there is no .git here.
ENV HUSKY=0 \
    CI=true
COPY package.json pnpm-lock.yaml ./
# Node 25+ no longer ships corepack, so install the exact pnpm pinned in packageManager.
# Corepack may append `+sha512.<hash>` to that field; npm does not understand it, so drop it.
RUN npm install -g "$(node -p "require('./package.json').packageManager.split('+')[0]")" \
 && npm cache clean --force

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS prod-deps
# --ignore-scripts: husky (prepare) is a devDependency and is not installed here.
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node-base AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Files stay root-owned and read-only for the node user, so the app cannot rewrite itself.
COPY package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# PRECOMPUTED_DIR defaults to the project root's data/precomputed, i.e. /app/data/precomputed.
COPY data/precomputed ./data/precomputed
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
