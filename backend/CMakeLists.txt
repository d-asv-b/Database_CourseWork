cmake_minimum_required(VERSION 3.25)

# vcpkg reads manifest features when project() loads the toolchain.
option(BUILD_TESTING "Configure backend tests" ON)
if(BUILD_TESTING)
    list(APPEND VCPKG_MANIFEST_FEATURES tests)
endif()

project(exchange_backend VERSION 0.1.0 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

find_package(Boost CONFIG REQUIRED COMPONENTS multiprecision)
find_package(Drogon CONFIG REQUIRED)
find_package(jsoncpp CONFIG REQUIRED)
find_package(libpqxx CONFIG REQUIRED)
find_package(spdlog CONFIG REQUIRED)
find_package(unofficial-sodium CONFIG REQUIRED)

add_library(exchange_domain STATIC
    src/domain/decimal.cpp
    src/domain/market_rules.cpp
)
target_compile_features(exchange_domain PUBLIC cxx_std_23)
target_include_directories(exchange_domain PUBLIC src)
target_link_libraries(exchange_domain PUBLIC Boost::multiprecision)

add_library(exchange_matching INTERFACE)
target_link_libraries(exchange_matching INTERFACE exchange_domain)

add_executable(exchange_backend
    src/main.cpp

    src/app/app.cpp
    src/app/config.cpp
    src/app/logging.cpp

    src/api/api.cpp

    src/db/database.cpp
)

target_link_libraries(exchange_backend PRIVATE spdlog::spdlog)
target_link_libraries(exchange_backend PRIVATE Drogon::Drogon)
target_link_libraries(exchange_backend PRIVATE libpqxx::pqxx)
target_link_libraries(exchange_backend PRIVATE exchange_domain)

include(CTest)
if(BUILD_TESTING)
    find_package(Catch2 3 CONFIG REQUIRED)
    include(Catch)

    add_executable(exchange_domain_tests
        tests/unit/domain_types_test.cpp
        tests/unit/domain_values_test.cpp
        tests/unit/market_rules_test.cpp
    )
    target_link_libraries(exchange_domain_tests PRIVATE exchange_domain Catch2::Catch2WithMain JsonCpp::JsonCpp)
    catch_discover_tests(exchange_domain_tests)
endif()
