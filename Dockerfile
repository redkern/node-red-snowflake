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
    && node ./disable-registry-installer-cli.js \
    && rm -rf node_modules/npm \
    && mkdir -p /data \
    && cp /opt/palette/docker/flows.json /data/flows.json \
    && chown -R 1000:1000 /data \
    && mkdir -p /node-runtime-libs/var/lib/dpkg/status.d \
    && for package in libssl3 libc6; do \
        dpkg-query -L "$package" | while IFS= read -r file; do \
            case "$file" in \
                /etc/*|/lib/*|/usr/*) \
                    if [ -f "$file" ] || [ -L "$file" ]; then \
                        target="/node-runtime-libs$file"; \
                        mkdir -p "$(dirname "$target")"; \
                        cp -a "$file" "$target"; \
                    fi \
                    ;; \
            esac; \
        done; \
        awk -v package="$package" 'BEGIN { RS = "" } $1 == "Package:" && $2 == package { print $0 "\n" }' /var/lib/dpkg/status \
            > "/node-runtime-libs/var/lib/dpkg/status.d/$package"; \
    done

ARG TARGETARCH
FROM --platform=linux/amd64 gcr.io/distroless/cc-debian12@sha256:6dc8478fd8e790ae427aeff51e588573dec83b13adb7e5d10505a717927009b5 AS distroless-amd64
FROM --platform=linux/arm64 gcr.io/distroless/cc-debian12@sha256:4bed9c8eff0e70bf6547aa04a3b1ea5bba63fb910707b3f94f45556edc2a9238 AS distroless-arm64
FROM --platform=linux/ppc64le gcr.io/distroless/cc-debian12@sha256:35447f37d6fb7f25b5c2a9a38120fca4e2c9cd8bab9e8ef32f2330a089f2847a AS distroless-ppc64le
FROM distroless-${TARGETARCH}

ENV NODE_ENV=production
ENV HOME=/data
ENV PATH=/nodejs/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
WORKDIR /opt/palette/docker
COPY --from=builder --chown=1000:1000 /opt/palette /opt/palette
COPY --from=builder --chown=1000:1000 /data /data
COPY --from=builder /node-runtime-libs/etc /etc
COPY --from=builder /node-runtime-libs/lib /lib
COPY --from=builder /node-runtime-libs/usr /usr
COPY --from=builder /node-runtime-libs/var/lib/dpkg/status.d/libc6 /var/lib/dpkg/status.d/libc6
COPY --from=builder /node-runtime-libs/var/lib/dpkg/status.d/libssl3 /var/lib/dpkg/status.d/libssl3
COPY --from=builder /usr/local/bin/node /nodejs/bin/node

USER 1000:1000
EXPOSE 1880 9550
ENTRYPOINT ["/nodejs/bin/node"]
CMD ["/opt/palette/docker/distroless-entrypoint.js"]
