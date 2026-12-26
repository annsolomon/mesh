# NEXA API + web console. Build from the repository root:
#   docker build -f backend/Dockerfile -t nexa-api .
FROM node:20-alpine AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

FROM node:20-alpine
ENV NODE_ENV=production PORT=8080 UPLOAD_DIR=/data/uploads/
WORKDIR /app
RUN addgroup -S nexa && adduser -S nexa -G nexa && mkdir -p /data/uploads && chown -R nexa:nexa /data
COPY --from=deps /app/backend/node_modules backend/node_modules
COPY backend/package.json backend/
COPY backend/src backend/src
COPY backend/migrations backend/migrations
COPY backend/scripts backend/scripts
COPY shared shared
COPY console console
USER nexa
WORKDIR /app/backend
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8080/ready || exit 1
CMD ["node", "src/server.js"]
