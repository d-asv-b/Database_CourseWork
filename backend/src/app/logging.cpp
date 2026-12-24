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
            "[%Y-%m-%dT%H:%M:%S.%eZ] [%^%l%$] [thread %t] %v",
            spdlog::pattern_time_type::utc
        );

        spdlog::set_default_logger(logger);

        if (!trantor::Logger::hasSpdLogSupport()) {
            throw std::runtime_error(
                "Trantor was built without spdlog support"
            );
        }

        trantor::Logger::setLogLevel(trantor::Logger::kWarn);
        trantor::Logger::enableSpdLog(logger);
    }
}
