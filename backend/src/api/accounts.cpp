#include "accounts.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/http.hpp"
#include "db/account_repository.hpp"
#include "db/database.hpp"
#include "oms/account_block.hpp"

#include <charconv>
#include <cstdint>
#include <exception>
#include <expected>
#include <string_view>
#include <utility>
#include <vector>

#include <json/value.h>

namespace exchange::server {
    namespace {
        std::expected<oms::AccountBlock, std::string_view> parseBlock(const Json::Value& body) {
            if (!body.isObject() || body.size() != 3 || !body["blocked"].isBool()) {
                return std::unexpected("Expected user_id, account_id and blocked.");
            }
            try {
                const auto owner = fromJson<types::UserId>(body["user_id"]);
                const auto account = fromJson<types::AccountId>(body["account_id"]);
                if (owner.value() > 0 && account.value() > 0) {
                    return oms::AccountBlock{owner, account, body["blocked"].asBool()};
                }
            }
            catch (const std::exception&) {
                return std::unexpected("Invalid account or user ID.");
            }
            return std::unexpected("IDs must be positive.");
        }

        drogon::HttpResponsePtr renderBlock(
            const drogon::HttpRequestPtr& request,
            oms::BlockResult result,
            bool blocked
        ) {
            if (result == oms::BlockResult::Missing) {
                return http::error(
                    request,
                    drogon::k404NotFound,
                    "ACCOUNT_NOT_FOUND",
                    "User account not found."
                );
            }
            if (result == oms::BlockResult::Busy) {
                return http::error(
                    request,
                    drogon::k409Conflict,
                    "ACCOUNT_BUSY",
                    "Orders changed. Refresh and retry."
                );
            }

            Json::Value body;
            body["blocked"] = blocked;
            return http::json_response(body, drogon::k200OK);
        }

        ProtectedHandler changeBlock(database::Database& db, oms::MarketQueue& queue) {
            return [&db, &queue](
                       const drogon::HttpRequestPtr& request,
                       const identity::AuthContext& auth,
                       http::Callback&& callback
                   ) {
                if (!auth.hasPermission(identity::Permission::ReadAnyAccount)) {
                    callback(
                        http::error(request, drogon::k403Forbidden, "FORBIDDEN", "Access denied.")
                    );
                    return;
                }
                const auto command = http::parse_request(request, callback, parseBlock);
                if (!command) {
                    return;
                }

                http::dispatch(
                    request,
                    std::move(callback),
                    [&db, &queue, input = *command](auto done) {
                        oms::setAccountBlock(db, queue, input, std::move(done));
                    },
                    [request, blocked = command->blocked](oms::BlockResult result) {
                        return renderBlock(request, result, blocked);
                    }
                );
            };
        }

        drogon::HttpResponsePtr renderAccounts(const std::vector<database::AccountView>& accounts) {
            Json::Value items(Json::arrayValue);
            for (const auto& account : accounts) {
                Json::Value item;
                item["id"] = toJson(account.id);
                item["asset_id"] = toJson(account.assetId);
                item["symbol"] = account.symbol;
                item["balance"] = toJson(account.balance);
                item["reserved"] = toJson(account.reserved);
                item["blocked"] = account.blocked;
                item["available"] = toJson(account.available);
                items.append(std::move(item));
            }
            return http::json_response(items, drogon::k200OK);
        }
    }

    void registerAccountRoute(
        database::Database& db,
        identity::SessionService& sessions,
        oms::MarketQueue& queue
    ) {
        http::register_route(
            "/api/v1/admin/accounts/block",
            drogon::Post,
            requireRole(sessions, "ADMIN", changeBlock(db, queue))
        );

        http::register_route(
            "/api/v1/accounts",
            drogon::Get,
            requireAuthentication(
                sessions,
                [&db](
                    const drogon::HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    http::Callback&& callback
                ) {
                    auto owner = auth.userId;
                    const auto& params = request->getParameters();
                    if (auto it = params.find("user_id"); it != params.end()) {
                        const auto& text = it->second;
                        std::int64_t id{};
                        const auto end = text.data() + text.size();
                        const auto [ptr, error] = std::from_chars(text.data(), end, id);
                        if (error != std::errc{} || ptr != end || id <= 0) {
                            callback(
                                http::error(
                                    request,
                                    drogon::k400BadRequest,
                                    "INVALID_USER_ID",
                                    "Expected a positive user_id."
                                )
                            );
                            return;
                        }
                        owner = types::UserId{id};
                    }
                    if (!auth.isOwner(owner) &&
                        !auth.hasPermission(identity::Permission::ReadAnyAccount)) {
                        callback(
                            http::error(
                                request,
                                drogon::k403Forbidden,
                                "FORBIDDEN",
                                "Access denied."
                            )
                        );
                        return;
                    }

                    http::dispatch(
                        request,
                        std::move(callback),
                        [&db, owner](auto done) {
                            db.query(
                                [owner](database::Transaction& tx) {
                                    return database::AccountRepository::list(tx, owner);
                                },
                                std::move(done)
                            );
                        },
                        renderAccounts
                    );
                }
            )
        );
    }
}
