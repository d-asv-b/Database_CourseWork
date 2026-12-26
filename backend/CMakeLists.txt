cmake_minimum_required(VERSION 3.25)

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

add_library(exchange_metrics src/app/metrics.cpp)
target_include_directories(exchange_metrics PUBLIC src)
target_link_libraries(exchange_metrics PUBLIC JsonCpp::JsonCpp PRIVATE spdlog::spdlog)

add_library(exchange_database src/db/connection.cpp src/db/database.cpp src/db/writer_lease.cpp)
target_include_directories(exchange_database PUBLIC src)
target_link_libraries(exchange_database PUBLIC exchange_metrics libpqxx::pqxx spdlog::spdlog)

add_library(exchange_market_queue src/oms/market_queue.cpp)
target_link_libraries(exchange_market_queue PUBLIC exchange_database exchange_matching)

add_library(exchange_domain
    src/domain/arithmetic.cpp
    src/domain/decimal.cpp
    src/domain/enums.cpp
)
target_include_directories(exchange_domain PUBLIC src)
target_compile_features(exchange_domain PUBLIC cxx_std_23)
target_link_libraries(exchange_domain PUBLIC Boost::multiprecision)

add_library(exchange_conversions
    src/conversion/domain_text.cpp
    src/api/domain_json.cpp
)
target_link_libraries(exchange_conversions PUBLIC exchange_domain JsonCpp::JsonCpp libpqxx::pqxx)

add_library(exchange_matching src/matching/order_book.cpp)
target_link_libraries(exchange_matching PUBLIC exchange_domain)

add_library(exchange_accounts src/db/account_repository.cpp)
target_link_libraries(exchange_accounts PUBLIC exchange_conversions PRIVATE spdlog::spdlog)

add_library(exchange_ledger
    src/db/ledger_repository.cpp
    src/ledger/ledger_service.cpp
)
target_link_libraries(exchange_ledger PUBLIC exchange_conversions PRIVATE spdlog::spdlog)

add_library(exchange_orders
    src/db/reservation_repository.cpp
    src/oms/account_block.cpp
    src/oms/admission.cpp
    src/oms/cancellation.cpp
    src/db/order_repository.cpp
    src/oms/order.cpp
    src/oms/placement.cpp
    src/oms/recovery.cpp
    src/oms/settlement.cpp
)
target_link_libraries(exchange_orders
    PUBLIC exchange_conversions exchange_matching
    PRIVATE exchange_accounts exchange_ledger exchange_database exchange_market_queue
)

add_library(exchange_transfers
    src/db/transfer_repository.cpp
    src/transfers/transfer_service.cpp
)
target_link_libraries(exchange_transfers PUBLIC exchange_accounts exchange_ledger PRIVATE spdlog::spdlog)

add_library(exchange_simulation
    src/simulation/controller.cpp
    src/db/simulation_repository.cpp
    src/simulation/generator.cpp
    src/simulation/simulator.cpp
)
target_link_libraries(exchange_simulation
    PUBLIC exchange_orders
    PRIVATE exchange_database exchange_market_queue exchange_transfers spdlog::spdlog
)

add_executable(exchange_scenario src/simulation/scenario.cpp src/api/domain_json.cpp)
target_link_libraries(exchange_scenario PRIVATE
    exchange_simulation exchange_database exchange_market_queue exchange_conversions
)

add_library(exchange_catalog
    src/catalog/catalog_service.cpp
    src/db/catalog_repository.cpp
)
target_link_libraries(exchange_catalog PUBLIC exchange_conversions PRIVATE exchange_market_queue exchange_orders)

add_library(exchange_identity
    src/db/identity_repository.cpp
    src/db/session_repository.cpp
    src/identity/password.cpp
    src/identity/email.cpp
    src/identity/password_hasher.cpp
    src/identity/registration_input.cpp
    src/identity/registration_service.cpp
    src/identity/token.cpp
    src/identity/authentication_service.cpp
    src/identity/login_rate_limiter.cpp
    src/identity/session_service.cpp
)
target_link_libraries(exchange_identity
    PUBLIC exchange_metrics exchange_conversions Trantor::Trantor
    PRIVATE unofficial-sodium::sodium
)

add_executable(exchange_backend
    src/api/analytics.cpp
    src/db/analytics.cpp
    src/api/accounts.cpp
    src/api/orders.cpp
    src/api/notifications.cpp
    src/api/simulation.cpp
    src/main.cpp

    src/app/app.cpp
    src/app/config.cpp
    src/app/logging.cpp

    src/api/api.cpp
    src/api/authentication.cpp
    src/api/authorization.cpp
    src/api/market_data.cpp
    src/db/market_data_repository.cpp
    src/api/catalog.cpp
    src/api/dto/catalog.cpp
    src/api/dto/echo.cpp
    src/api/dto/login.cpp
    src/api/dto/registration.cpp
    src/api/http.cpp
    src/api/registration.cpp
    src/api/registration_error.cpp
    src/api/dto/transfer.cpp
    src/api/transfers.cpp

    src/db/demo_repository.cpp
)

target_link_libraries(exchange_backend PRIVATE spdlog::spdlog)
target_link_libraries(exchange_backend PRIVATE Drogon::Drogon)
target_link_libraries(exchange_backend PRIVATE exchange_conversions)
target_link_libraries(exchange_backend PRIVATE exchange_simulation exchange_identity exchange_catalog exchange_accounts exchange_transfers exchange_orders exchange_market_queue)

include(CTest)
if(BUILD_TESTING)
    find_package(Catch2 3 CONFIG REQUIRED)
    include(Catch)

    add_executable(matching_tests tests/unit/order_book.cpp)
    target_link_libraries(matching_tests PRIVATE exchange_matching Catch2::Catch2WithMain)
    catch_discover_tests(matching_tests)

    add_executable(market_queue_tests
        tests/unit/market_queue.cpp
        tests/integration/writer_lease.cpp
    )
    target_link_libraries(market_queue_tests PRIVATE exchange_market_queue Catch2::Catch2WithMain)
    catch_discover_tests(market_queue_tests ADD_TAGS_AS_LABELS PROPERTIES TIMEOUT 30)

    add_executable(database_tests
        tests/integration/database.cpp
        src/app/config.cpp
    )
    target_include_directories(database_tests PRIVATE src)
    target_link_libraries(database_tests
        PRIVATE Catch2::Catch2WithMain exchange_database
    )
    catch_discover_tests(database_tests
        PROPERTIES
            LABELS integration
            TIMEOUT 30
    )

    add_executable(ledger_tests
        tests/integration/ledger.cpp
        src/app/config.cpp
    )
    target_link_libraries(ledger_tests PRIVATE
        exchange_ledger exchange_database Catch2::Catch2WithMain
    )
    target_compile_definitions(ledger_tests PRIVATE
        MIGRATIONS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../database/migrations"
    )
    catch_discover_tests(ledger_tests ADD_TAGS_AS_LABELS PROPERTIES TIMEOUT 30)

    add_executable(transfer_tests
        tests/integration/transfers.cpp
        src/app/config.cpp
    )
    target_link_libraries(transfer_tests PRIVATE
        exchange_transfers exchange_database spdlog::spdlog Catch2::Catch2WithMain
    )
    target_compile_definitions(transfer_tests PRIVATE
        MIGRATIONS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../database/migrations"
    )
    catch_discover_tests(transfer_tests ADD_TAGS_AS_LABELS PROPERTIES TIMEOUT 30)

    find_package(Python3 REQUIRED COMPONENTS Interpreter)
    add_test(NAME scenario_reference
        COMMAND "${Python3_EXECUTABLE}" -B
            "${CMAKE_CURRENT_SOURCE_DIR}/scripts/scenario/test_reference.py"
    )
    add_test(NAME scenario_archive
        COMMAND "${Python3_EXECUTABLE}" -B
            "${CMAKE_CURRENT_SOURCE_DIR}/scripts/scenario/test_archive.py"
            $<TARGET_FILE:exchange_scenario>
    )
    set_tests_properties(scenario_archive PROPERTIES
        LABELS integration TIMEOUT 120 SKIP_RETURN_CODE 77
    )

    add_executable(simulation_tests
        tests/unit/simulation.cpp
        tests/integration/simulation.cpp
        src/app/config.cpp
    )
    target_link_libraries(simulation_tests PRIVATE
        exchange_simulation exchange_database exchange_market_queue Catch2::Catch2WithMain
    )
    target_compile_definitions(simulation_tests PRIVATE
        MIGRATIONS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../database/migrations"
    )
    catch_discover_tests(simulation_tests ADD_TAGS_AS_LABELS PROPERTIES TIMEOUT 30)

    add_executable(order_repository_tests
        tests/integration/order_repository.cpp
        tests/integration/settlement.cpp
        tests/integration/reconciliation.cpp
        src/app/config.cpp
    )
    target_link_libraries(order_repository_tests PRIVATE
        exchange_orders exchange_market_queue exchange_transfers Catch2::Catch2WithMain
    )
    target_compile_definitions(order_repository_tests PRIVATE
        MIGRATIONS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../database/migrations"
    )
    catch_discover_tests(order_repository_tests PROPERTIES LABELS integration TIMEOUT 30)

    add_executable(identity_tests
        src/api/analytics.cpp
        src/db/analytics.cpp
        src/api/accounts.cpp
        src/api/orders.cpp
        src/api/simulation.cpp
        tests/integration/accounts.cpp
        tests/unit/registration.cpp
        tests/unit/password_hasher.cpp
        tests/unit/auth.cpp
        tests/unit/login.cpp
        tests/integration/registration.cpp
        tests/integration/sessions.cpp
        tests/integration/auth_http.cpp
        src/api/authentication.cpp
        src/api/authorization.cpp
        src/api/market_data.cpp
        src/db/market_data_repository.cpp
        src/api/catalog.cpp
        src/api/dto/catalog.cpp
        src/api/dto/login.cpp
        src/api/dto/registration.cpp
        src/api/http.cpp
        src/api/registration.cpp
        src/api/registration_error.cpp
        src/api/dto/transfer.cpp
        src/api/transfers.cpp
        src/app/config.cpp
    )
    target_link_libraries(identity_tests PRIVATE
        exchange_simulation exchange_identity exchange_catalog exchange_accounts exchange_transfers exchange_orders exchange_market_queue Drogon::Drogon unofficial-sodium::sodium spdlog::spdlog Catch2::Catch2WithMain
    )
    target_compile_definitions(identity_tests PRIVATE
        MIGRATIONS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../database/migrations"
    )
    catch_discover_tests(identity_tests ADD_TAGS_AS_LABELS PROPERTIES TIMEOUT 30)

    add_executable(arithmetic_tests
        tests/unit/arithmetic.cpp
    )
    target_link_libraries(arithmetic_tests PRIVATE exchange_domain Catch2::Catch2WithMain)
    catch_discover_tests(arithmetic_tests)

    add_executable(conversion_tests
        tests/unit/domain_json.cpp
        tests/unit/domain_sql.cpp
        tests/integration/domain_sql.cpp
    )
    target_link_libraries(conversion_tests
        PRIVATE exchange_conversions Catch2::Catch2WithMain)
    catch_discover_tests(conversion_tests ADD_TAGS_AS_LABELS)

    add_executable(http_tests
        tests/unit/http.cpp
        src/api/registration_error.cpp
        src/api/dto/registration.cpp
        src/api/dto/echo.cpp
        src/api/http.cpp
    )
    target_link_libraries(http_tests
        PRIVATE exchange_identity Drogon::Drogon spdlog::spdlog Catch2::Catch2WithMain
    )
    catch_discover_tests(http_tests)

    add_executable(decimal_tests
        tests/unit/decimal.cpp
    )
    target_link_libraries(decimal_tests
        PRIVATE exchange_domain Catch2::Catch2WithMain)
    catch_discover_tests(decimal_tests)

    add_executable(enum_tests
        tests/unit/enums.cpp
    )
    target_link_libraries(enum_tests
        PRIVATE exchange_domain Catch2::Catch2WithMain)
    catch_discover_tests(enum_tests)
endif()
