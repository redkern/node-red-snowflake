FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS builder

RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends libssl3 \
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
    && cp /opt/palette/docker/flows.json /data/flows.json \
    && chown -R 1000:1000 /data \
    && mkdir -p /node-runtime-libs/var/lib/dpkg/status.d \
    && dpkg-query -L libssl3 | while IFS= read -r file; do \
        case "$file" in \
            /usr/*) \
                if [ -f "$file" ] || [ -L "$file" ]; then \
                    target="/node-runtime-libs$file"; \
                    mkdir -p "$(dirname "$target")"; \
                    cp -a "$file" "$target"; \
                fi \
                ;; \
        esac; \
    done \
    && awk -v package=libssl3 'BEGIN { RS = "" } $1 == "Package:" && $2 == package { print $0 "\n" }' /var/lib/dpkg/status \
        > /node-runtime-libs/var/lib/dpkg/status.d/libssl3

ARG TARGETARCH
FROM --platform=linux/amd64 gcr.io/distroless/cc-debian12@sha256:777e96cf322c46bc32aca926c263624c4dc8d7cf37e2fa65ba2c7e697318ebbb AS distroless-amd64
FROM --platform=linux/arm64 gcr.io/distroless/cc-debian12@sha256:9ae6393649d0c55122c66fe6d4803b0d85b2d7b60b2b09b690ce80c086f40a83 AS distroless-arm64
FROM --platform=linux/ppc64le gcr.io/distroless/cc-debian12@sha256:da8c53d450c34dbf8e232277bf27b642d6734175c68dc6f4dd7a2ee08a7f446c AS distroless-ppc64le
FROM distroless-${TARGETARCH}

ENV NODE_ENV=production
ENV HOME=/data
ENV PATH=/nodejs/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /opt/palette/docker
COPY --from=builder --chown=1000:1000 /opt/palette /opt/palette
COPY --from=builder --chown=1000:1000 /data /data
COPY --from=builder /node-runtime-libs/usr /usr
COPY --from=builder /node-runtime-libs/var/lib/dpkg/status.d/libssl3 /var/lib/dpkg/status.d/libssl3
COPY --from=builder /usr/local/bin/node /nodejs/bin/node

USER 1000:1000
EXPOSE 1880 9550
ENTRYPOINT ["/nodejs/bin/node"]
CMD ["/opt/palette/docker/distroless-entrypoint.js"]
