FROM mcr.microsoft.com/devcontainers/base:ubuntu-24.04

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    autoconf automake autoconf-archive bison build-essential ca-certificates cmake curl \
    fish flex gdb git libtool linux-libc-dev ninja-build perl pkg-config \
    postgresql-client python3 python3-venv tar unzip zip \
    && rm -rf /var/lib/apt/lists/*

ENV VCPKG_ROOT=/opt/vcpkg
ENV PATH="${VCPKG_ROOT}:${PATH}"

COPY backend/vcpkg.json /tmp/exchange-vcpkg.json
RUN baseline="$(python3 -c 'import json; print(json.load(open("/tmp/exchange-vcpkg.json"))["builtin-baseline"])')" \
    && git init "${VCPKG_ROOT}" \
    && git -C "${VCPKG_ROOT}" remote add origin https://github.com/microsoft/vcpkg.git \
    && git -C "${VCPKG_ROOT}" fetch --no-tags origin "${baseline}" \
    && git -C "${VCPKG_ROOT}" checkout --detach FETCH_HEAD \
    && "${VCPKG_ROOT}/bootstrap-vcpkg.sh" -disableMetrics \
    && chown -R vscode:vscode "${VCPKG_ROOT}" \
    && rm /tmp/exchange-vcpkg.json
