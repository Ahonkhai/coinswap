# The Telegram bot (manual-settlement desk). Runs as a non-root user; everything it
# keeps (the encrypted wallet vault and its databases) lives in /data, a mounted disk.
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY . .
RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production COINSWAP_DATA=/data
# The vault file is written to the working directory, so work in /data.
WORKDIR /data
CMD ["node", "/app/bot/run.mjs"]
