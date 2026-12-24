# Private repository root context. No web build step reads runtime credentials.
FROM node:24-bookworm-slim AS base
WORKDIR /srv
COPY operations/package*.json ./operations/
RUN npm ci --prefix operations --omit=dev --no-fund --no-audit
COPY operations/legacy-stock.js operations/domain.js operations/connections.js operations/vault.js operations/stock.js ./operations/
RUN mkdir /srv/private && chown node:node /srv/private
ENV NODE_ENV=production PRIVATE_DIR=/srv/private

FROM base AS collector
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
RUN operations/node_modules/.bin/playwright install --with-deps chromium
COPY operations/collect.js operations/reader.js ./operations/
USER node
CMD ["node","operations/collect.js"]

FROM base AS web
RUN apt-get update && apt-get install -y --no-install-recommends python3 && apt-get clean
COPY operations/reseller.js operations/reseller_rules.py operations/reseller_projection.py operations/reseller-sync.py operations/reseller-import.cjs ./operations/
COPY data.json ingredients.json suppliers.json ./
COPY logos/ ./logos/
COPY operations/stock-source.js operations/server.js operations/channel.js operations/market.js operations/market-api.js operations/documents.js operations/workflow.js operations/NanumGothic* ./operations/
COPY operations/public/ ./operations/public/
COPY operations/photos/ ./operations/photos/
USER node
CMD ["node","operations/server.js"]
