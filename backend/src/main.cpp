#include "app/app.hpp"
#include "app/logging.hpp"

#include <cstdlib>
#include <exception>
#include <iostream>

#include <spdlog/spdlog.h>

using namespace exchange::app;

int main() {
    try {
        Config config = Config::load();

        init_logging(config.logging);

        App app(config);
        app.initialize();
        app.start();
    }
    catch (const std::exception& err) {
        spdlog::critical("Fatal error: {}", err.what());
        return EXIT_FAILURE;
    }

    spdlog::info("Graceful shutdown.");

    return EXIT_SUCCESS;
}
