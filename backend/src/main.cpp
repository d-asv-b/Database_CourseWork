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
    catch (const std::exception&) {
        spdlog::critical("Backend startup or execution failed");
        return EXIT_FAILURE;
    }

    spdlog::info("Graceful shutdown.");

    return EXIT_SUCCESS;
}
