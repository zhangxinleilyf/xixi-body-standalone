FROM node:24.22.2-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY web ./web
COPY desktop/review-content.mjs ./desktop/review-content.mjs
RUN npm run build
FROM python:3.13.5-slim-bookworm
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 DSH_HOME=/runtime
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && useradd --uid 1000 --create-home body
COPY backend ./backend
COPY data ./data
COPY LICENSE ./LICENSE
COPY --from=build /app/node_modules/@fontsource-variable/manrope/LICENSE ./licenses/manrope.txt
COPY --from=build /app/node_modules/lucide-react/LICENSE ./licenses/lucide.txt
COPY --from=build /app/node_modules/react/LICENSE ./licenses/react.txt
COPY --from=build /app/node_modules/react-dom/LICENSE ./licenses/react-dom.txt
COPY --from=build /app/web/index.html /app/web/app.js /app/web/app.css /app/web/mark.svg ./web/
COPY --from=build /app/web/*.webp /app/web/*.png /app/web/manifest.webmanifest ./web/
USER body
EXPOSE 8732
CMD ["uvicorn","backend.main:app","--host","0.0.0.0","--port","8732","--no-proxy-headers"]
