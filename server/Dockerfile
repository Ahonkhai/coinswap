FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY scripts/patch-lock.mjs ./scripts/
RUN node scripts/patch-lock.mjs && npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# The database lives in /app/data (mounted as a volume so it survives restarts).
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 8787
CMD ["node", "dist/index.js"]
