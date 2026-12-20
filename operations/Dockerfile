# Build with the repository root as context, from a private source only.
FROM node:24-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production PRIVATE_DIR=/srv/private
COPY data.json ingredients.json suppliers.json ./
COPY logos/ ./logos/
COPY operations/package.json operations/domain.js operations/server.js ./operations/
COPY operations/public/ ./operations/public/
COPY operations/photos/ ./operations/photos/
RUN mkdir /srv/private && chown node:node /srv/private
USER node
CMD ["node","operations/server.js"]
