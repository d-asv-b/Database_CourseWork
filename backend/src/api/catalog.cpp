#include "catalog.hpp"

#include "api/authorization.hpp"
#include "api/domain_json.hpp"
#include "api/dto/catalog.hpp"
#include "api/http.hpp"
#include "catalog/catalog_service.hpp"
#include "conversion/domain_text.hpp"

#include <algorithm>
#include <cstddef>
#include <optional>
#include <stdexcept>
#include <string_view>
#include <utility>
#include <variant>
#include <vector>

namespace exchange::server {
    namespace {
        drogon::HttpResponsePtr catalogError(
            const drogon::HttpRequestPtr& request,
            const catalog::Failure& failure
        ) {
            if (const auto* databaseError = std::get_if<database::Status>(&failure)) {
                return http::database_error(request, *databaseError);
            }
            using catalog::Error;
            using namespace drogon;
            switch (std::get<Error>(failure)) {
                case Error::InvalidAsset:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INVALID_ASSET",
                        "Expected an uppercase alphanumeric symbol, a valid name and 0 to 20 decimals."
                    );
                case Error::InvalidPair:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INVALID_PAIR",
                        "Base and quote assets must differ."
                    );
                case Error::InvalidParameters:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INVALID_MARKET_PARAMETERS",
                        "Tick, step and minimum must match the asset precision and quantity grid."
                    );
                case Error::InvalidStatus:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INVALID_MARKET_STATUS",
                        "Expected ACTIVE or INACTIVE."
                    );
                case Error::AssetNotFound:
                    return http::error(
                        request,
                        k404NotFound,
                        "ASSET_NOT_FOUND",
                        "Asset not found."
                    );
                case Error::MarketNotFound:
                    return http::error(
                        request,
                        k404NotFound,
                        "MARKET_NOT_FOUND",
                        "Market not found."
                    );
                case Error::AssetPrecisionInUse:
                    return http::error(
                        request,
                        k409Conflict,
                        "ASSET_PRECISION_IN_USE",
                        "Asset precision is fixed once the asset is used by a market or an account."
                    );
                case Error::MarketActive:
                    return http::error(
                        request,
                        k409Conflict,
                        "MARKET_ACTIVE",
                        "Trading parameters can only be changed on an inactive market."
                    );
                case Error::OpenOrders:
                    return http::error(
                        request,
                        k409Conflict,
                        "MARKET_HAS_OPEN_ORDERS",
                        "Market has open orders."
                    );
            }
            return http::database_error(request, database::Status::Internal);
        }

        template <typename Id> std::optional<Id> parseId(std::string_view text) {
            try {
                return conversion::Text<Id>::parse(text);
            }
            catch (const std::invalid_argument&) {
                return std::nullopt;
            }
        }

        template <typename Id, typename Item>
        using ListMethod = void (catalog::CatalogService::*)(
            std::optional<Id>,
            catalog::Completion<std::vector<Item>>
        );

        template <typename Input, typename Item>
        using CreateMethod = void (catalog::CatalogService::*)(Input, catalog::Completion<Item>);

        template <typename Id, typename Input, typename Item>
        using UpdateMethod =
            void (catalog::CatalogService::*)(Id, Input, catalog::Completion<Item>);

        template <typename Id, typename Item>
        void registerList(
            const char* path,
            identity::SessionService& sessions,
            catalog::CatalogService& service,
            ListMethod<Id, Item> list,
            Json::Value (*render)(const Item&)
        ) {
            http::register_route(
                path,
                drogon::Get,
                requireAuthentication(
                    sessions,
                    [&service, list, render](
                        const drogon::HttpRequestPtr& request,
                        const identity::AuthContext&,
                        http::Callback&& callback
                    ) {
                        std::optional<Id> after;
                        if (request->parameters().contains("after")) {
                            after = parseId<Id>(request->getParameter("after"));
                            if (!after) {
                                callback(
                                    http::error(
                                        request,
                                        drogon::k400BadRequest,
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
                            [&service, list, after](auto done) {
                                (service.*list)(after, std::move(done));
                            },
                            [render](const std::vector<Item>& items) {
                                Json::Value body;
                                Json::Value page(Json::arrayValue);
                                const auto count =
                                    std::min(items.size(), std::size_t{catalog::pageSize});
                                for (std::size_t i = 0; i < count; ++i) {
                                    page.append(render(items[i]));
                                }
                                body["items"] = std::move(page);
                                body["next_after"] = count < items.size()
                                                         ? toJson(items[count - 1].id)
                                                         : Json::Value(Json::nullValue);
                                return http::json_response(body, drogon::k200OK);
                            },
                            catalogError
                        );
                    }
                )
            );
        }

        template <typename Input, typename Operation, typename Render>
        void write(
            const drogon::HttpRequestPtr& request,
            http::Callback callback,
            std::expected<Input, std::string_view> (*parse)(const Json::Value&),
            Operation operation,
            Render render,
            drogon::HttpStatusCode status
        ) {
            auto input = http::parse_request(request, callback, parse);
            if (!input) {
                return;
            }
            http::dispatch(
                request,
                std::move(callback),
                [operation, input = std::move(*input)](auto done) mutable {
                    operation(std::move(input), std::move(done));
                },
                [render, status](const auto& item) {
                    return http::json_response(render(item), status);
                },
                catalogError
            );
        }

        template <typename Input, typename Item>
        void registerCreate(
            const char* path,
            identity::Permission permission,
            identity::SessionService& sessions,
            catalog::CatalogService& service,
            CreateMethod<Input, Item> create,
            std::expected<Input, std::string_view> (*parse)(const Json::Value&),
            Json::Value (*render)(const Item&)
        ) {
            http::register_route(
                path,
                drogon::Post,
                requirePermission(
                    sessions,
                    permission,
                    [&service, create, parse, render](
                        const drogon::HttpRequestPtr& request,
                        const identity::AuthContext&,
                        http::Callback&& callback
                    ) {
                        write(
                            request,
                            std::move(callback),
                            parse,
                            [&service, create](Input input, auto done) {
                                (service.*create)(std::move(input), std::move(done));
                            },
                            render,
                            drogon::k201Created
                        );
                    }
                )
            );
        }

        template <typename Id, typename Input, typename Item>
        void registerUpdate(
            const char* path,
            identity::Permission permission,
            identity::SessionService& sessions,
            catalog::CatalogService& service,
            UpdateMethod<Id, Input, Item> update,
            std::expected<Input, std::string_view> (*parse)(const Json::Value&),
            Json::Value (*render)(const Item&)
        ) {
            http::register_route(
                path,
                drogon::Put,
                requirePermission(
                    sessions,
                    permission,
                    [&service, update, parse, render](
                        const drogon::HttpRequestPtr& request,
                        const identity::AuthContext&,
                        http::Callback&& callback
                    ) {
                        const auto& route = request->getRoutingParameters();
                        const auto id = route.empty() ? std::nullopt : parseId<Id>(route.front());
                        if (!id) {
                            callback(
                                http::error(
                                    request,
                                    drogon::k400BadRequest,
                                    "INVALID_ID",
                                    "Expected a BIGINT identifier."
                                )
                            );
                            return;
                        }
                        write(
                            request,
                            std::move(callback),
                            parse,
                            [&service, update, id = *id](Input input, auto done) {
                                (service.*update)(id, std::move(input), std::move(done));
                            },
                            render,
                            drogon::k200OK
                        );
                    }
                )
            );
        }
    }

    void registerCatalogRoutes(
        catalog::CatalogService& service,
        identity::SessionService& sessions
    ) {
        using catalog::CatalogService;
        using identity::Permission;
        registerList(
            "/api/v1/assets",
            sessions,
            service,
            &CatalogService::listAssets,
            dto::assetResponse
        );
        registerList(
            "/api/v1/markets",
            sessions,
            service,
            &CatalogService::listMarkets,
            dto::marketResponse
        );
        registerCreate(
            "/api/v1/assets",
            Permission::ManageAssets,
            sessions,
            service,
            &CatalogService::createAsset,
            dto::parseNewAsset,
            dto::assetResponse
        );
        registerUpdate(
            "/api/v1/assets/{id}",
            Permission::ManageAssets,
            sessions,
            service,
            &CatalogService::updateAsset,
            dto::parseAssetDetails,
            dto::assetResponse
        );
        registerCreate(
            "/api/v1/markets",
            Permission::ManageMarkets,
            sessions,
            service,
            &CatalogService::createMarket,
            dto::parseNewMarket,
            dto::marketResponse
        );
        registerUpdate(
            "/api/v1/markets/{id}/parameters",
            Permission::ManageMarkets,
            sessions,
            service,
            &CatalogService::updateMarket,
            dto::parseParameters,
            dto::marketResponse
        );
        registerUpdate(
            "/api/v1/markets/{id}/status",
            Permission::ManageMarkets,
            sessions,
            service,
            &CatalogService::setMarketStatus,
            dto::parseMarketStatus,
            dto::marketResponse
        );
    }
}
