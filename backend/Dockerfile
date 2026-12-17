# Multi-stage container build for running the persistent ChargeTap backend with SQLite storage.
FROM node:22-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev && mkdir -p /app/data

ENV HOST=0.0.0.0
ENV PORT=4000
ENV DB_PATH=/app/data/chargetap.db

EXPOSE 4000

CMD ["node", "dist/index.js"]
