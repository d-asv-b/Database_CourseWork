#include "orders.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/http.hpp"
#include "db/database.hpp"
#include "db/order_repository.hpp"
#include "oms/cancellation.hpp"
#include "oms/placement.hpp"

#include <algorithm>
#include <array>
#include <expected>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include <drogon/HttpAppFramework.h>
#include <drogon/HttpMiddleware.h>

namespace exchange::server {
    namespace {
        using namespace drogon;
        using namespace types;
        constexpr auto path = "/api/v1/orders";
        constexpr int pageSize = 50;

        template <typename Id> Id positiveId(std::string_view text) {
            const auto id = conversion::Text<Id>::parse(text);
            if (id.value() <= 0) {
                throw std::invalid_argument("Expected a positive ID");
            }
            return id;
        }

        std::expected<oms::PlaceOrder, std::string_view> parseOrder(const Json::Value& json) {
            constexpr auto invalid =
                "Expected market_id, side, order_type, quantity and optional price, max_quote_amount or request_key.";

            if (!json.isObject()) {
                return std::unexpected(invalid);
            }

            constexpr std::array<std::string_view, 7> allowedFields{
                "market_id",
                "side",
                "order_type",
                "quantity",
                "price",
                "request_key",
                "max_quote_amount"
            };

            for (const auto& field : json.getMemberNames()) {
                if (std::ranges::find(allowedFields, field) == allowedFields.end()) {
                    return std::unexpected(invalid);
                }
            }

            try {
                oms::PlaceOrder command{
                    UserId{0},
                    fromJson<MarketId>(json["market_id"]),
                    fromJson<OrderSide>(json["side"]),
                    fromJson<OrderType>(json["order_type"]),
                    fromJson<Quantity>(json["quantity"]),
                    fromJson<std::optional<Price>>(json["price"]),
                    fromJson<std::optional<Amount>>(json["max_quote_amount"])
                };
                if (json.isMember("request_key")) {
                    if (!json["request_key"].isString()) {
                        return std::unexpected(invalid);
                    }
                    auto key = json["request_key"].asString();
                    constexpr auto allowed =
                        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._:-";
                    const bool validSize = !key.empty() && key.size() <= 128;
                    if (!validSize || key.find_first_not_of(allowed) != std::string::npos) {
                        return std::unexpected(invalid);
                    }
                    command.requestKey = std::move(key);
                }
                if (command.marketId.value() > 0) {
                    return command;
                }
            }
            catch (const std::invalid_argument&) {
                return std::unexpected(invalid);
            }
            catch (const std::overflow_error&) {
                return std::unexpected(invalid);
            }
            return std::unexpected(invalid);
        }

        Json::Value orderJson(const oms::Order& order) {
            Json::Value body;
            body["id"] = toJson(order.id);
            body["market_id"] = toJson(order.marketId);
            body["side"] = toJson(order.side);
            body["order_type"] = toJson(order.type);
            body["status"] = toJson(order.progress.status);
            body["quantity"] = toJson(order.quantity);
            body["filled_quantity"] = toJson(order.progress.filledQuantity);
            body["remaining_quantity"] = toJson(order.remaining());
            body["price"] = toJson(order.price);
            body["created_at"] = toJson(order.createdAt);
            body["updated_at"] = toJson(order.updatedAt);
            body["matching_pending"] = order.progress.matchingPending;
            return body;
        }

        HttpResponsePtr renderPlacement(
            const HttpRequestPtr& request,
            const oms::Placement& order
        ) {
            if (order) {
                return http::json_response(orderJson(*order), k201Created);
            }

            switch (order.error()) {
                case oms::PlacementError::RequestConflict:
                    return http::error(
                        request,
                        k409Conflict,
                        "ORDER_REQUEST_CONFLICT",
                        "Request key already used for a different order."
                    );
                case oms::PlacementError::MarketNotFound:
                    return http::error(
                        request,
                        k404NotFound,
                        "MARKET_NOT_FOUND",
                        "Market not found."
                    );
                case oms::PlacementError::InvalidOrder:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INVALID_ORDER",
                        "Order cannot be accepted under the market rules."
                    );
                case oms::PlacementError::AccountBlocked:
                    return http::error(
                        request,
                        k409Conflict,
                        "ACCOUNT_BLOCKED",
                        "An account for this market is blocked."
                    );
                case oms::PlacementError::InsufficientFunds:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INSUFFICIENT_FUNDS",
                        "Available funds do not cover the order reserve."
                    );
            }
            return http::database_error(request, database::Status::Internal);
        }

        HttpResponsePtr missingOrder(const HttpRequestPtr& request) {
            return http::error(request, k404NotFound, "ORDER_NOT_FOUND", "Order not found.");
        }

        void postOrder(
            database::Database& db,
            oms::MarketQueue& queue,
            const HttpRequestPtr& request,
            UserId owner,
            http::Callback callback
        ) {
            auto command = http::parse_request(request, callback, parseOrder);
            if (!command) {
                return;
            }

            command->userId = owner;
            http::dispatch(
                request,
                std::move(callback),
                [&db, &queue, command = std::move(*command)](auto done) {
                    oms::placeOrder(db, queue, command, std::move(done));
                },
                [request](const oms::Placement& result) { return renderPlacement(request, result); }
            );
        }

        HttpResponsePtr renderCancellation(
            const HttpRequestPtr& request,
            const oms::Cancellation& result
        ) {
            if (result) {
                return http::json_response(orderJson(*result), k200OK);
            }
            switch (result.error()) {
                case oms::CancelError::NotFound:
                    return missingOrder(request);
                case oms::CancelError::NotOwner:
                    return http::error(
                        request,
                        k403Forbidden,
                        "NOT_OWNER",
                        "Only the owner can cancel this order."
                    );
                case oms::CancelError::InvalidOrderState:
                    return http::error(
                        request,
                        k409Conflict,
                        "INVALID_ORDER_STATE",
                        "Order cannot be canceled."
                    );
            }
            return http::database_error(request, database::Status::Internal);
        }

        void handleOrder(
            database::Database& db,
            oms::MarketQueue& queue,
            const HttpRequestPtr& request,
            UserId owner,
            std::string_view rawId,
            http::Callback callback
        ) {
            std::optional<OrderId> id;
            try {
                id = positiveId<OrderId>(rawId);
            }
            catch (const std::invalid_argument&) {
                callback(missingOrder(request));
                return;
            }

            if (request->method() == Delete) {
                http::dispatch(
                    request,
                    std::move(callback),
                    [&db, &queue, owner, id = *id](auto done) {
                        oms::cancelOrder(db, queue, id, owner, std::move(done));
                    },
                    [request](const oms::Cancellation& result) {
                        return renderCancellation(request, result);
                    }
                );
                return;
            }

            http::dispatch(
                request,
                std::move(callback),
                [&db, owner, id = *id](auto done) {
                    db.queryReadOnly(
                        [owner, id](database::Transaction& tx) -> std::optional<oms::Order> {
                            auto order = database::OrderRepository{}.find(tx, id);
                            if (order && order->userId == owner) {
                                return order;
                            }
                            return std::nullopt;
                        },
                        std::move(done)
                    );
                },
                [request](const std::optional<oms::Order>& order) {
                    return order ? http::json_response(orderJson(*order), k200OK)
                                 : missingOrder(request);
                }
            );
        }

        using HistoryPage = std::optional<std::vector<oms::Order>>;

        std::optional<OrderId> parseHistoryCursor(const HttpRequestPtr& request) {
            if (!request->parameters().contains("before")) {
                return std::nullopt;
            }

            return positiveId<OrderId>(request->getParameter("before"));
        }

        bool parseOpenOnly(const HttpRequestPtr& request) {
            if (!request->parameters().contains("open_only")) {
                return false;
            }

            const auto value = request->getParameter("open_only");
            if (value == "true") {
                return true;
            }
            if (value == "false") {
                return false;
            }

            throw std::invalid_argument("Expected a boolean open_only.");
        }

        HistoryPage loadOrderHistory(
            database::Transaction& tx,
            UserId owner,
            std::optional<OrderId> before,
            bool openOnly
        ) {
            const database::OrderRepository orders;
            std::optional<database::OrderHistoryCursor> cursor;
            if (before) {
                const auto order = orders.find(tx, *before);
                if (!order || order->userId != owner) {
                    return std::nullopt;
                }

                cursor = database::OrderHistoryCursor{order->createdAt, order->id};
            }

            return orders.history(tx, owner, pageSize + 1, cursor, openOnly);
        }

        HttpResponsePtr renderOrderHistory(const HttpRequestPtr& request, const HistoryPage& page) {
            if (!page) {
                return missingOrder(request);
            }

            const auto count = std::min(page->size(), std::size_t{pageSize});
            Json::Value items(Json::arrayValue);
            for (std::size_t i = 0; i < count; ++i) {
                items.append(orderJson((*page)[i]));
            }

            Json::Value body;
            body["items"] = std::move(items);
            body["next_before"] =
                count < page->size() ? toJson((*page)[count - 1].id) : Json::Value(Json::nullValue);
            return http::json_response(body, k200OK);
        }

        void getHistory(
            database::Database& db,
            const HttpRequestPtr& request,
            UserId owner,
            http::Callback callback
        ) {
            std::optional<OrderId> before;
            try {
                before = parseHistoryCursor(request);
            }
            catch (const std::invalid_argument&) {
                callback(http::error(request, k400BadRequest, "INVALID_CURSOR", "Invalid before."));
                return;
            }

            bool openOnly = false;
            try {
                openOnly = parseOpenOnly(request);
            }
            catch (const std::invalid_argument&) {
                callback(
                    http::error(request, k400BadRequest, "INVALID_QUERY", "Invalid open_only.")
                );
                return;
            }

            http::dispatch(
                request,
                std::move(callback),
                [&db, owner, before, openOnly](auto done) {
                    db.queryReadOnly(
                        [owner, before, openOnly](database::Transaction& tx) {
                            return loadOrderHistory(tx, owner, before, openOnly);
                        },
                        std::move(done)
                    );
                },
                [request](const HistoryPage& page) { return renderOrderHistory(request, page); }
            );
        }
    }

    void registerOrderRoutes(
        database::Database& db,
        oms::MarketQueue& queue,
        identity::SessionService& sessions
    ) {
        http::register_route(
            path,
            Post,
            requireAuthentication(
                sessions,
                [&db, &queue](
                    const HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    http::Callback&& callback
                ) { postOrder(db, queue, request, auth.userId, std::move(callback)); }
            )
        );

        http::register_route(
            path,
            Get,
            requireAuthentication(
                sessions,
                [&db](
                    const HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    http::Callback&& callback
                ) { getHistory(db, request, auth.userId, std::move(callback)); }
            )
        );

        drogon::app().registerHandler(
            "/api/v1/orders/{1}",
            [&db,
             &queue,
             &sessions](const HttpRequestPtr& request, http::Callback&& callback, std::string id) {
                auto handler = requireAuthentication(
                    sessions,
                    [&db, &queue, id = std::move(id)](
                        const HttpRequestPtr& authorized,
                        const identity::AuthContext& auth,
                        http::Callback&& reply
                    ) { handleOrder(db, queue, authorized, auth.userId, id, std::move(reply)); }
                );
                handler(request, std::move(callback));
            },
            {Get, Delete, Options, HttpOptionsMiddleware::classTypeName()}
        );
    }
}
