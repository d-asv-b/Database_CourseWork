FROM ubuntu:24.04 AS build
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    autoconf automake autoconf-archive bison build-essential ca-certificates cmake curl \
    flex git libtool linux-libc-dev ninja-build perl pkg-config python3 tar unzip zip
ENV VCPKG_ROOT=/opt/vcpkg VCPKG_MAX_CONCURRENCY=2
WORKDIR /src/backend
COPY backend/vcpkg.json ./
RUN baseline="$(python3 -c 'import json; print(json.load(open("vcpkg.json"))["builtin-baseline"])')" \
    && git init "$VCPKG_ROOT" \
    && git -C "$VCPKG_ROOT" fetch --depth=1 --no-tags https://github.com/microsoft/vcpkg.git "$baseline" \
    && git -C "$VCPKG_ROOT" checkout --detach FETCH_HEAD \
    && "$VCPKG_ROOT/bootstrap-vcpkg.sh" -disableMetrics
COPY backend/CMakeLists.txt backend/CMakePresets.json ./
COPY backend/src src
RUN cmake --preset release && cmake --build --preset release --parallel 2

FROM postgres:18-trixie AS tools
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY database database
COPY backend/scripts/scenario backend/scripts/scenario
COPY deploy/*.py deploy/*.sql deploy/*.sh deploy/
COPY --from=build /src/backend/build/release/exchange_scenario /usr/local/bin/
ENTRYPOINT ["bash", "deploy/operate.sh"]

FROM ubuntu:24.04 AS api
RUN apt-get update && apt-get install -y --no-install-recommends curl util-linux \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
COPY --from=build /src/backend/build/release/exchange_backend /usr/local/bin/
COPY deploy/start.sh ./
ENTRYPOINT ["bash", "start.sh"]

FROM node:24-bookworm-slim AS ui
WORKDIR /ui
COPY docs/openapi.yaml /docs/openapi.yaml
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
ENV VITE_API_BASE_URL=/api/v1
RUN npm run build

FROM caddy:2-alpine AS edge
COPY --from=ui /ui/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
