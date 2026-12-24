#include "accounts.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/http.hpp"
#include "db/account_repository.hpp"
#include "db/database.hpp"

#include <charconv>
#include <cstdint>
#include <utility>
#include <vector>

#include <json/value.h>

namespace exchange::server {
    namespace {
        drogon::HttpResponsePtr renderAccounts(const std::vector<database::AccountView>& accounts) {
            Json::Value items(Json::arrayValue);
            for (const auto& account : accounts) {
                Json::Value item;
                item["id"] = toJson(account.id);
                item["asset_id"] = toJson(account.assetId);
                item["symbol"] = account.symbol;
                item["balance"] = toJson(account.balance);
                item["reserved"] = toJson(account.reserved);
                item["available"] = toJson(account.available);
                items.append(std::move(item));
            }
            return http::json_response(items, drogon::k200OK);
        }
    }

    void registerAccountRoute(database::Database& db, identity::SessionService& sessions) {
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
