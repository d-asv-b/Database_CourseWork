#include "transfers.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/dto/transfer.hpp"
#include "api/http.hpp"
#include "conversion/domain_text.hpp"
#include "db/database.hpp"
#include "db/transfer_repository.hpp"
#include "transfers/transfer_service.hpp"

#include <algorithm>
#include <cstddef>
#include <expected>
#include <optional>
#include <stdexcept>
#include <utility>
#include <vector>

namespace exchange::server {
    namespace {
        using namespace drogon;
        constexpr auto path = "/api/v1/transfers";

        using TransferResult = std::expected<transfers::Transfer, transfers::Error>;

        HttpResponsePtr renderTransfer(
            const HttpRequestPtr& request,
            const TransferResult& result
        ) {
            if (!result) {
                switch (result.error()) {
                    case transfers::Error::InvalidCommand:
                        return http::error(
                            request,
                            k422UnprocessableEntity,
                            "INVALID_TRANSFER",
                            "Expected a positive amount matching the asset precision."
                        );
                    case transfers::Error::UnknownAsset:
                        return http::error(
                            request,
                            k404NotFound,
                            "ASSET_NOT_FOUND",
                            "Asset not found."
                        );
                    case transfers::Error::AccountBlocked:
                        return http::error(
                            request,
                            k409Conflict,
                            "ACCOUNT_BLOCKED",
                            "This account is blocked."
                        );
                    case transfers::Error::KeyConflict:
                        return http::error(
                            request,
                            k409Conflict,
                            "IDEMPOTENCY_CONFLICT",
                            "This key was already used for a different transfer on this account."
                        );
                }
                return http::database_error(request, database::Status::Internal);
            }

            if (result->status == types::TransferStatus::Rejected) {
                return http::error(
                    request,
                    k422UnprocessableEntity,
                    "TRANSFER_REJECTED",
                    "The transfer cannot be posted against the account balances."
                );
            }

            return http::json_response(dto::transferResponse(*result), k201Created);
        }

        HttpResponsePtr transferDatabaseError(
            const HttpRequestPtr& request,
            database::Status status
        ) {
            if (status == database::Status::CommitUnknown) {
                return http::error(
                    request,
                    k500InternalServerError,
                    "COMMIT_UNKNOWN",
                    "Outcome unknown. Retry with the same Idempotency-Key and request body."
                );
            }
            return http::database_error(request, status);
        }

        void postTransfer(
            database::Database& db,
            const HttpRequestPtr& request,
            types::UserId owner,
            http::Callback&& callback
        ) {
            const auto& key = request->getHeader("idempotency-key");
            if (!transfers::validRequestKey(key)) {
                callback(
                    http::error(
                        request,
                        k400BadRequest,
                        "INVALID_IDEMPOTENCY_KEY",
                        "Expected an Idempotency-Key with 1 to 64 ASCII letters, digits or . _ : -."
                    )
                );
                return;
            }

            auto command = http::parse_request(request, callback, dto::parseTransfer);
            if (!command) {
                return;
            }
            command->requestKey = key;

            http::dispatch(
                request,
                std::move(callback),
                [&db, owner, command = std::move(*command)](auto done) mutable {
                    db.query(
                        [owner, command = std::move(command)](database::Transaction& tx) {
                            return transfers::TransferService::execute(tx, owner, command);
                        },
                        std::move(done)
                    );
                },
                [request](const TransferResult& result) { return renderTransfer(request, result); },
                transferDatabaseError
            );
        }

        HttpResponsePtr renderHistory(const std::vector<transfers::Transfer>& rows) {
            const auto count = std::min(rows.size(), std::size_t{transfers::pageSize});

            Json::Value items(Json::arrayValue);
            for (std::size_t i = 0; i < count; ++i) {
                items.append(dto::transferResponse(rows[i]));
            }

            Json::Value body;
            body["items"] = std::move(items);
            body["next_before"] =
                count < rows.size() ? toJson(rows[count - 1].id) : Json::Value(Json::nullValue);

            return http::json_response(body, k200OK);
        }

        void getHistory(
            database::Database& db,
            const HttpRequestPtr& request,
            types::UserId owner,
            http::Callback&& callback
        ) {
            std::optional<types::FundTransferId> before;
            if (request->parameters().contains("before")) {
                try {
                    before = conversion::Text<types::FundTransferId>::parse(
                        request->getParameter("before")
                    );
                }
                catch (const std::invalid_argument&) {
                    callback(
                        http::error(
                            request,
                            k400BadRequest,
                            "INVALID_CURSOR",
                            "Expected a BIGINT cursor."
                        )
                    );
                    return;
                }
            }

            http::dispatch(
                request,
                std::move(callback),
                [&db, owner, before](auto done) {
                    db.query(
                        [owner, before](database::Transaction& tx) {
                            return database::TransferRepository::history(tx, owner, before);
                        },
                        std::move(done)
                    );
                },
                renderHistory
            );
        }
    }

    void registerTransferRoutes(database::Database& db, identity::SessionService& sessions) {
        http::register_route(
            path,
            drogon::Post,
            requireAuthentication(
                sessions,
                [&db](
                    const drogon::HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    http::Callback&& callback
                ) { postTransfer(db, request, auth.userId, std::move(callback)); }
            )
        );

        http::register_route(
            path,
            drogon::Get,
            requireAuthentication(
                sessions,
                [&db](
                    const drogon::HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    http::Callback&& callback
                ) { getHistory(db, request, auth.userId, std::move(callback)); }
            )
        );
    }
}
