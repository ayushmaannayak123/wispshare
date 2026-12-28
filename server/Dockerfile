# WispShare API
FROM node:20-alpine
ENV NODE_ENV=production
WORKDIR /app

# Install production dependencies first so this layer is cached between builds.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .
RUN mkdir -p uploads && chown -R node:node /app
USER node

EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-4000}/api/health > /dev/null || exit 1

# node handles SIGTERM itself (see server.js) so `docker stop` saves pending edits.
CMD ["node", "server.js"]
