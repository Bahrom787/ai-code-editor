# Image in which user code runs. At run time it has no network (network_mode=none).
# Node.js is copied from the official node image so the build needs only Docker Hub and PyPI.
FROM node:22-alpine AS node

FROM python:3.12-alpine
COPY --from=node /usr/lib/libstdc++.so.6* /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version && npm --version \
 && pip install --no-cache-dir pytest==8.3.5 \
 && mkdir -p /workspace && chown 65534:65534 /workspace
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 NPM_CONFIG_CACHE=/tmp/.npm NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /workspace
USER 65534:65534
CMD ["sh"]
