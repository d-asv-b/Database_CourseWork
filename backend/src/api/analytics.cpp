#include "analytics.hpp"

#include "api/authorization.hpp"
#include "api/http.hpp"
#include "api/market_data.hpp"
#include "conversion/domain_text.hpp"
#include "db/analytics.hpp"
#include "db/database.hpp"

#include <cstdint>
#include <exception>
#include <stdexcept>
#include <string>
#include <utility>

#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>
#include <json/value.h>
#include <pqxx/pqxx>

namespace exchange::server {
    namespace {
        using database::Report;
        using database::ReportFilter;
        using Integer = conversion::Text<std::int64_t>;

        ReportFilter parseFilter(const drogon::HttpRequestPtr& req, Report report) {
            ReportFilter filter{.report = report};
            const auto& params = req->parameters();

            if (params.contains("limit")) {
                const auto limit = Integer::parse(req->getParameter("limit"));
                if (limit < 1 || limit > 100) {
                    throw std::invalid_argument("Invalid limit");
                }
                filter.limit = static_cast<int>(limit);
            }

            if (params.contains("offset")) {
                const auto offset = Integer::parse(req->getParameter("offset"));
                if (offset < 0 || offset > 1000000) {
                    throw std::invalid_argument("Invalid offset");
                }
                filter.offset = static_cast<int>(offset);
            }

            if (params.contains("market_id")) {
                const auto id = Integer::parse(req->getParameter("market_id"));
                if (id <= 0 || report == Report::Transfers) {
                    throw std::invalid_argument("Invalid market");
                }
                filter.market = id;
            }

            if (report != Report::Book) {
                filter.range = parseTimeRange(req);
            }
            else {
                const bool historical =
                    params.contains("from") || params.contains("to") || params.contains("interval");
                if (historical) {
                    throw std::invalid_argument("Only current depth is available");
                }
            }
            return filter;
        }

        drogon::HttpResponsePtr renderReport(const pqxx::result& rows) {
            Json::Value items(Json::arrayValue);
            for (const auto& row : rows) {
                Json::Value item;
                for (const auto& field : row) {
                    // BIGINT и NUMERIC отдаём без потери точности.
                    item[std::string{field.name()}] = field.is_null()
                                                          ? Json::Value(Json::nullValue)
                                                          : Json::Value(field.as<std::string>());
                }
                items.append(std::move(item));
            }
            Json::Value body;
            body["items"] = std::move(items);
            return http::json_response(body, drogon::k200OK);
        }

        void handleReport(
            database::Database& db,
            Report report,
            const drogon::HttpRequestPtr& req,
            http::Callback&& callback
        ) {
            ReportFilter filter{};
            try {
                filter = parseFilter(req, report);
            }
            catch (const std::exception&) {
                callback(
                    http::error(
                        req,
                        drogon::k400BadRequest,
                        "INVALID_QUERY",
                        "Invalid report parameters."
                    )
                );
                return;
            }

            http::dispatch(
                req,
                std::move(callback),
                [&db, filter](auto done) {
                    db.queryReadOnly(
                        [filter](database::Transaction& tx) {
                            return database::readReport(tx, filter);
                        },
                        std::move(done)
                    );
                },
                renderReport
            );
        }

        ProtectedHandler makeReportHandler(database::Database& db, Report report) {
            return [&db, report](
                       const drogon::HttpRequestPtr& req,
                       const identity::AuthContext&,
                       http::Callback&& callback
                   ) {
                handleReport(db, report, req, std::move(callback));
            };
        }
    }

    void registerAnalyticsRoutes(database::Database& db, identity::SessionService& sessions) {
        const auto add = [&](const std::string& name, Report report) {
            http::register_route(
                "/api/v1/admin/analytics/" + name,
                drogon::Get,
                requireRole(sessions, "ADMIN", makeReportHandler(db, report))
            );
        };

        add("trades", Report::Trades);
        add("orders", Report::Orders);
        add("transfers", Report::Transfers);
        add("book", Report::Book);
    }
}
