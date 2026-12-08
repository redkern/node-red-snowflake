#!/bin/sh
set -eu

if [ ! -e /data/node_modules ]; then
    ln -s /opt/palette/docker/node_modules /data/node_modules
fi

if [ ! -e /data/flows.json ]; then
    cp /opt/palette/docker/flows.json /data/flows.json
fi

exec "$@"
