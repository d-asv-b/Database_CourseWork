FROM grafana/k6:1.0.0@sha256:f21270290d702cbf0a7d6ba5d7ed100b63bcb233b558b885ed787547b3488279 AS client
FROM postgres:18@sha256:5bf055c7e002b432aea71501b03b09c53097f68e4456a87529efb48637fae579
COPY --from=client /usr/bin/k6 /usr/local/bin/k6
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    build-essential cmake ninja-build libboost-dev libpqxx-dev libpq-dev libspdlog-dev \
    libsodium-dev libjsoncpp-dev zlib1g-dev uuid-dev libssl-dev libbrotli-dev curl python3 ca-certificates
WORKDIR /tmp
RUN curl -fsSL https://codeload.github.com/an-tao/trantor/tar.gz/refs/tags/v1.5.28 -o t.tar.gz \
    && tar -xzf t.tar.gz \
    && cmake -G Ninja -S trantor-1.5.28 -B t -DUSE_SPDLOG=ON -DCMAKE_BUILD_TYPE=Release -DBUILD_C-ARES=OFF \
    && cmake --build t -j4 --target install
RUN curl -fsSL https://codeload.github.com/drogonframework/drogon/tar.gz/refs/tags/v1.9.13 -o d.tar.gz \
    && tar -xzf d.tar.gz \
    && cmake -G Ninja -S drogon-1.9.13 -B d -DUSE_SUBMODULE=OFF -DBUILD_ORM=OFF -DBUILD_CTL=OFF \
        -DBUILD_TESTING=OFF -DBUILD_EXAMPLES=OFF -DBUILD_YAML_CONFIG=OFF -DCMAKE_BUILD_TYPE=Release \
    && cmake --build d -j4 --target install
WORKDIR /work
COPY backend/CMakeLists.txt backend/
COPY backend/src backend/src
COPY tests/load/build.sh tests/load/matching.cpp tests/load/
RUN bash tests/load/build.sh
COPY database database
COPY tests/reconcile.sql tests/
COPY tests/load/*.py tests/load/*.js tests/load/*.sql tests/load/
COPY tests/load/start.sh tests/load/
ENTRYPOINT ["bash", "tests/load/start.sh"]
