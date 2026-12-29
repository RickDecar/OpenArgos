FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

RUN pnpm install --frozen-lockfile --filter @openargos/shared --filter @openargos/api

COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN pnpm --filter @openargos/shared build && pnpm --filter @openargos/api build
RUN pnpm --filter @openargos/api --prod deploy /prod/api

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build --chown=node:node /prod/api /app

USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
