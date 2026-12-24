#!/usr/bin/env bash
set -euo pipefail

# Пакеты Debian поставляют библиотеки без имён целей vcpkg.
mkdir -p /tmp/r02-packages
cd /tmp/r02-packages
cat >BoostConfig.cmake <<'CMAKE'
add_library(Boost::multiprecision INTERFACE IMPORTED)
CMAKE
cat >libpqxxConfig.cmake <<'CMAKE'
add_library(libpqxx::pqxx INTERFACE IMPORTED)
target_include_directories(libpqxx::pqxx INTERFACE /usr/include/postgresql)
target_link_libraries(libpqxx::pqxx INTERFACE pqxx pq)
CMAKE
cat >unofficial-sodiumConfig.cmake <<'CMAKE'
add_library(unofficial-sodium::sodium INTERFACE IMPORTED)
target_link_libraries(unofficial-sodium::sodium INTERFACE sodium)
CMAKE

cd /work
cmake -S backend -B /tmp/release -G Ninja -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_TESTING=OFF -DCMAKE_PREFIX_PATH=/tmp/r02-packages
cmake --build /tmp/release --target exchange_backend -j4
g++ -std=c++23 -O3 -DNDEBUG -Ibackend/src tests/load/matching.cpp \
    /tmp/release/libexchange_matching.a /tmp/release/libexchange_domain.a -o /tmp/matching
