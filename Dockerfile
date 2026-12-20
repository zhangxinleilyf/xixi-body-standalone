FROM node:24.22.2-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY web ./web
RUN npm run build
RUN npm prune --omit=dev --no-audit --no-fund

FROM node:24.22.2-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8732 DSH_HOME=/runtime
COPY server.js package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY lib ./lib
COPY scripts/reset-admin.js scripts/snapshot.js ./scripts/
COPY data ./data
COPY LICENSE ./LICENSE
COPY --from=build /app/node_modules/@fontsource-variable/manrope/LICENSE ./licenses/manrope.txt
COPY --from=build /app/node_modules/lucide-react/LICENSE ./licenses/lucide.txt
COPY --from=build /app/node_modules/react/LICENSE ./licenses/react.txt
COPY --from=build /app/node_modules/react-dom/LICENSE ./licenses/react-dom.txt
COPY --from=build /app/web/index.html /app/web/app.js /app/web/app.css /app/web/mark.svg ./web/
COPY --from=build /app/web/trail.webp /app/web/strength.webp /app/web/cycle.webp ./web/
USER node
EXPOSE 8732
CMD ["node","server.js"]
