#include "logging.hpp"

#include <spdlog/spdlog.h>
#include <spdlog/sinks/stdout_color_sinks.h>
#include <spdlog/sinks/stdout_sinks.h>

#include <trantor/utils/Logger.h>

namespace exchange::app {
    void init_logging(const LoggingConfig& config) {
        auto logger = config.text_color
            ? spdlog::stdout_color_mt("exchange")
            : spdlog::stdout_logger_mt("exchange");

        logger->set_level(config.level);
        logger->set_pattern(
            "[%Y-%m-%d %H:%M:%S.%e] [%^%l%$] [thread %t] %v"
        );

        spdlog::set_default_logger(logger);

        if (!trantor::Logger::hasSpdLogSupport()) {
            throw std::runtime_error(
                "Trantor was built without spdlog support"
            );
        }

        trantor::Logger::setLogLevel(trantor::Logger::kTrace);
        trantor::Logger::enableSpdLog(logger);
    }
}
