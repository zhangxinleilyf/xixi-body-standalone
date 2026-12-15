FROM node:24.22.2-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY web ./web
COPY lib/client.js ./lib/client.js
RUN npm run build

FROM node:24.22.2-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8732 DSH_HOME=/runtime
COPY server.js package.json ./
COPY lib ./lib
COPY data ./data
COPY --from=build /app/web/index.html /app/web/app.js ./web/
USER node
EXPOSE 8732
CMD ["node","server.js"]
