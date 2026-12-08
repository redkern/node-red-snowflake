FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -r /var/lib/apt/lists

ENV NODE_ENV=production
WORKDIR /opt/palette
COPY package.json index.js README.md CHANGELOG.md LICENSE SECURITY.md ./
COPY lib ./lib
COPY nodes ./nodes
COPY docs ./docs
COPY docker ./docker

WORKDIR /opt/palette/docker
RUN npm ci --omit=dev --install-links \
    && npm cache clean --force \
    && mkdir -p /data \
    && chown node:node /data \
    && chmod 755 entrypoint.sh

USER node
EXPOSE 1880 9550
ENTRYPOINT ["/opt/palette/docker/entrypoint.sh"]
CMD ["node", "/opt/palette/docker/node_modules/node-red/red.js", "--userDir", "/data", "--settings", "/opt/palette/docker/settings.js"]
