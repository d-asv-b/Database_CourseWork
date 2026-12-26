#include "analytics_fixture.hpp"
#include "identity_schema.hpp"
#include "test_database.hpp"

#include "api/accounts.hpp"
#include "api/analytics.hpp"
#include "api/authentication.hpp"
#include "api/authorization.hpp"
#include "api/catalog.hpp"
#include "api/http.hpp"
#include "api/market_data.hpp"
#include "api/orders.hpp"
#include "api/registration.hpp"
#include "api/simulation.hpp"
#include "api/transfers.hpp"
#include "app/config.hpp"
#include "catalog/catalog_service.hpp"
#include "conversion/domain_text.hpp"
#include "db/catalog_repository.hpp"
#include "db/database.hpp"
#include "db/identity_repository.hpp"
#include "db/session_repository.hpp"
#include "domain/id.hpp"
#include "identity/auth.hpp"
#include "identity/authentication_service.hpp"
#include "identity/password_hasher.hpp"
#include "identity/registration_service.hpp"
#include "identity/session_service.hpp"
#include "identity/token.hpp"
#include "oms/market_queue.hpp"
#include "simulation/controller.hpp"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstddef>
#include <exception>
#include <future>
#include <memory>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

#include <catch2/catch_test_macros.hpp>
#include <drogon/Cookie.h>
#include <drogon/HttpAppFramework.h>
#include <drogon/HttpClient.h>
#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>
#include <json/value.h>
#include <pqxx/pqxx>
#include <trantor/net/EventLoopThread.h>

using namespace exchange;

namespace {
    constexpr std::string_view allowedOrigin = "https://exchange.example";
    constexpr std::string_view loginPath = "/api/v1/auth/login";
    constexpr std::string_view refreshPath = "/api/v1/auth/refresh";
    constexpr std::string_view logoutPath = "/api/v1/auth/logout";
    constexpr std::string_view mePath = "/api/v1/auth/me";
    constexpr auto cookieName = "refresh_token";
    constexpr auto adminPath = "/api/v1/test/admin";
    constexpr auto ownerPath = "/api/v1/test/owner";

    struct RequestData {
            std::string_view origin = allowedOrigin;
            std::string_view csrf{};
            std::string_view body{};
            std::string_view access{};
            std::string_view refresh{};
            std::string_view userId{};
            std::string_view key{};
    };

    drogon::HttpResponsePtr send(
        const drogon::HttpClientPtr& client,
        const drogon::HttpRequestPtr& request
    ) {
        INFO(request->methodString() << " " << request->path());
        const auto [result, response] = client->sendRequest(request, 5);
        REQUIRE(result == drogon::ReqResult::Ok);
        REQUIRE(response);
        return response;
    }

    drogon::HttpResponsePtr send(
        const drogon::HttpClientPtr& client,
        drogon::HttpMethod method,
        std::string_view path,
        const RequestData& data = {}
    ) {
        auto request = drogon::HttpRequest::newHttpRequest();
        request->setMethod(method);
        request->setPath(std::string(path));
        if (!data.origin.empty()) {
            request->addHeader("Origin", std::string(data.origin));
        }
        if (!data.csrf.empty()) {
            request->addHeader("X-CSRF-Protection", std::string(data.csrf));
        }
        if (!data.body.empty()) {
            request->setContentTypeCode(drogon::CT_APPLICATION_JSON);
            request->setBody(std::string(data.body));
        }
        if (!data.access.empty()) {
            request->addHeader("Authorization", "Bearer " + std::string(data.access));
        }
        if (!data.refresh.empty()) {
            request->addCookie(cookieName, std::string(data.refresh));
        }
        if (!data.userId.empty()) {
            request->setParameter("id", std::string(data.userId));
        }
        if (!data.key.empty()) {
            request->addHeader("Idempotency-Key", std::string(data.key));
        }
        return send(client, request);
    }

    const Json::Value& jsonBody(const drogon::HttpResponsePtr& response) {
        const auto& json = response->getJsonObject();
        REQUIRE(json);
        return *json;
    }

    struct IssuedTokens {
            std::string access;
            std::string refresh;
    };

    void verifyStoredTokens(test::IdentitySchema& schema, const IssuedTokens& tokens) {
        pqxx::read_transaction tx(schema.admin);
        constexpr auto selectSession =
            "SELECT id FROM user_sessions WHERE access_token_hash = $1 AND refresh_token_hash = $2";
        const auto matches = tx.exec(
            selectSession,
            pqxx::params{
                identity::Token::hash(tokens.access),
                identity::Token::hash(tokens.refresh)
            }
        );
        REQUIRE(matches.size() == 1);
    }

    IssuedTokens issuedTokens(const drogon::HttpResponsePtr& response, bool rotated = false) {
        REQUIRE(response->statusCode() == drogon::k200OK);
        const auto& json = jsonBody(response);
        REQUIRE(json["access_token"].isString());
        CHECK(json.size() == 3);
        CHECK(json["token_type"].asString() == "Bearer");
        CHECK(json["expires_in"].asInt() == 900);
        CHECK(response->getHeader("cache-control") == "no-store");
        CHECK(response->getHeader("access-control-allow-origin") == allowedOrigin);
        CHECK(response->getHeader("access-control-allow-credentials") == "true");

        const auto& cookie = response->getCookie(cookieName);
        CHECK(cookie.isHttpOnly());
        CHECK(cookie.isSecure());
        CHECK(cookie.path() == "/api/v1/auth");
        CHECK(cookie.sameSite() == drogon::Cookie::SameSite::kStrict);
        if (rotated) {
            CHECK(cookie.maxAge() > 0);
            CHECK(cookie.maxAge() <= 3600);
        }
        else {
            CHECK(cookie.maxAge() == 604800);
        }
        auto access = json["access_token"].asString();
        REQUIRE(identity::Token::valid(access));
        REQUIRE(identity::Token::valid(cookie.value()));
        return {std::move(access), cookie.value()};
    }

    void registerTestRoutes(identity::SessionService& sessions) {
        const auto noContent = [](const drogon::HttpRequestPtr&,
                                  const identity::AuthContext&,
                                  server::http::Callback&& callback) {
            auto response = drogon::HttpResponse::newHttpResponse();
            response->setStatusCode(drogon::k204NoContent);
            callback(response);
        };
        server::http::register_route(
            "/api/v1/test/role",
            drogon::Get,
            server::requireRole(sessions, "ADMIN", noContent)
        );
        server::http::register_route(
            adminPath,
            drogon::Get,
            server::requirePermission(sessions, identity::Permission::ManageMarkets, noContent)
        );
        server::http::register_route(
            ownerPath,
            drogon::Get,
            server::requireAuthentication(
                sessions,
                [noContent](
                    const drogon::HttpRequestPtr& request,
                    const identity::AuthContext& auth,
                    server::http::Callback&& callback
                ) {
                    const auto owner =
                        conversion::Text<types::UserId>::parse(request->getParameter("id"));
                    if (auth.isOwner(owner)) {
                        noContent(request, auth, std::move(callback));
                        return;
                    }
                    callback(
                        server::http::error(
                            request,
                            drogon::k403Forbidden,
                            "FORBIDDEN",
                            "Access denied."
                        )
                    );
                }
            )
        );
    }

    void verifyPreflight(const drogon::HttpClientPtr& client) {
        const auto preflight = [&](std::string_view origin) {
            auto request = drogon::HttpRequest::newHttpRequest();
            request->setMethod(drogon::Options);
            request->setPath(std::string(refreshPath));
            request->addHeader("Origin", std::string(origin));
            request->addHeader("Access-Control-Request-Method", "POST");
            request->addHeader(
                "Access-Control-Request-Headers",
                "authorization, x-csrf-protection"
            );
            return send(client, request);
        };
        const auto allowed = preflight(allowedOrigin);
        CHECK(allowed->statusCode() == drogon::k204NoContent);
        CHECK(allowed->getHeader("access-control-allow-origin") == allowedOrigin);
        CHECK(allowed->getHeader("access-control-allow-credentials") == "true");
        auto headers = allowed->getHeader("access-control-allow-headers");
        std::ranges::transform(headers, headers.begin(), [](unsigned char c) {
            return static_cast<char>(std::tolower(c));
        });
        CHECK(headers.contains("authorization"));
        CHECK(headers.contains("x-csrf-protection"));
        CHECK(allowed->getHeader("access-control-allow-methods").contains("POST"));

        const auto denied = preflight("https://untrusted.example");
        CHECK(denied->statusCode() == drogon::k403Forbidden);
        CHECK(denied->getHeader("access-control-allow-origin").empty());
        CHECK(denied->getHeader("access-control-allow-credentials").empty());
    }

    void verifyCatalog(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const std::string& traderId,
        std::string_view traderToken,
        std::string_view adminToken
    ) {
        const auto call = [&](drogon::HttpMethod method,
                              std::string_view path,
                              std::string_view body,
                              drogon::HttpStatusCode status,
                              std::string_view token) {
            const auto response = send(client, method, path, {.body = body, .access = token});
            REQUIRE(response->statusCode() == status);
            return jsonBody(response);
        };
        const auto admin = [&](drogon::HttpMethod method,
                               std::string_view path,
                               std::string_view body,
                               drogon::HttpStatusCode status) {
            return call(method, path, body, status, adminToken);
        };
        using namespace drogon;
        constexpr auto assetsPath = "/api/v1/assets";
        constexpr auto marketsPath = "/api/v1/markets";
        constexpr auto btc = R"({"symbol":"BTC","name":"Bitcoin","decimals":8})";
        constexpr auto parameters =
            R"({"tick_size":"0.1","quantity_step":"0.001","min_quantity":"0.001"})";
        constexpr auto inactive = R"({"status":"INACTIVE"})";
        constexpr auto active = R"({"status":"ACTIVE"})";

        call(Get, marketsPath, {}, k401Unauthorized, {});
        CHECK(call(Get, marketsPath, {}, k200OK, traderToken)["items"].empty());
        call(Post, assetsPath, btc, k403Forbidden, traderToken);
        CHECK(
            admin(
                Post,
                assetsPath,
                R"({"symbol":"bad","name":"Bad","decimals":21})",
                k422UnprocessableEntity
            )["code"]
                .asString() == "INVALID_ASSET"
        );
        const auto base = admin(Post, assetsPath, btc, k201Created)["id"].asString();
        admin(Post, assetsPath, btc, k409Conflict);
        const auto quote = admin(
                               Post,
                               assetsPath,
                               R"({"symbol":"USDT","name":"Tether","decimals":6})",
                               k201Created
        )["id"]
                               .asString();
        const auto basePath = std::string(assetsPath) + "/" + base;
        const auto quotePath = std::string(assetsPath) + "/" + quote;
        admin(Put, quotePath, R"({"name":"Tether","decimals":2})", k200OK);

        const auto marketInput = [&](const std::string& quoteId, std::string_view minimum) {
            return "{\"base_asset_id\":\"" + base + "\",\"quote_asset_id\":\"" + quoteId +
                   "\",\"tick_size\":\"0.01\",\"quantity_step\":\"0.001\",\"min_quantity\":\"" +
                   std::string(minimum) + "\"}";
        };
        admin(Post, marketsPath, marketInput(base, "0.001"), k422UnprocessableEntity);
        admin(Post, marketsPath, marketInput("999999", "0.001"), k404NotFound);
        admin(Post, marketsPath, marketInput(quote, "0.001"), k422UnprocessableEntity);
        admin(Put, quotePath, R"({"name":"Tether","decimals":6})", k200OK);
        admin(Post, marketsPath, marketInput(quote, "0.0011"), k422UnprocessableEntity);
        admin(Post, marketsPath, marketInput(quote, "0.001000000000000000001"), k400BadRequest);
        call(Post, marketsPath, marketInput(quote, "0.001"), k403Forbidden, traderToken);

        const auto market = admin(Post, marketsPath, marketInput(quote, "0.001"), k201Created);
        const auto id = market["id"].asString();
        CHECK(market["status"].asString() == "INACTIVE");
        admin(Post, marketsPath, marketInput(quote, "0.001"), k409Conflict);
        admin(Put, basePath, R"({"name":"Bitcoin","decimals":7})", k409Conflict);
        CHECK(
            admin(Put, basePath, R"({"name":"Bitcoin renamed","decimals":8})", k200OK)["symbol"]
                .asString() == "BTC"
        );
        const auto paramsPath = std::string(marketsPath) + "/" + id + "/parameters";
        const auto statusPath = std::string(marketsPath) + "/" + id + "/status";

        call(Put, statusPath, active, k403Forbidden, traderToken);
        admin(Put, "/api/v1/markets/invalid/status", active, k400BadRequest);
        admin(Put, paramsPath, parameters, k200OK);
        admin(Put, statusPath, active, k200OK);
        admin(
            Put,
            paramsPath,
            R"({"tick_size":"0.2","quantity_step":"0.001","min_quantity":"0.001"})",
            k409Conflict
        );

        {
            pqxx::work tx(schema.admin);
            constexpr auto pendingOrder = R"sql(
                INSERT INTO orders (user_id, market_id, side, order_type, quantity, price, matching_pending)
                VALUES ($1, $2, 'SELL', 'LIMIT', 0.002, 10, true)
            )sql";
            tx.exec(pendingOrder, pqxx::params{traderId, id});
            tx.commit();
        }
        CHECK(
            admin(Put, statusPath, inactive, k409Conflict)["code"].asString() ==
            "MARKET_HAS_OPEN_ORDERS"
        );
        {
            pqxx::work tx(schema.admin);
            constexpr auto stopMarket = "UPDATE markets SET status = 'INACTIVE' WHERE id = $1";
            tx.exec(stopMarket, pqxx::params{id});
            tx.commit();
        }
        CHECK(
            admin(
                Put,
                paramsPath,
                R"({"tick_size":"3","quantity_step":"0.001","min_quantity":"0.003"})",
                k409Conflict
            )["code"]
                .asString() == "MARKET_HAS_OPEN_ORDERS"
        );
        {
            pqxx::work tx(schema.admin);
            constexpr auto clearPending = R"sql(
                UPDATE orders SET status = 'CANCELED', matching_pending = false WHERE market_id = $1
            )sql";
            tx.exec(clearPending, pqxx::params{id});
            tx.commit();
        }
        admin(
            Put,
            paramsPath,
            R"({"tick_size":"3","quantity_step":"0.001","min_quantity":"0.003"})",
            k200OK
        );

        const auto listed = call(Get, marketsPath, {}, k200OK, traderToken);
        REQUIRE(listed["items"].size() == 1);
        CHECK(listed["items"][0]["id"].asString() == id);
        CHECK(listed["items"][0]["base_asset_id"].asString() == base);
        CHECK(listed["items"][0]["quote_asset_id"].asString() == quote);
        CHECK(listed["items"][0]["tick_size"].asString() == "3");
        CHECK(listed["next_after"].isNull());
        auto nextRequest = drogon::HttpRequest::newHttpRequest();
        nextRequest->setMethod(Get);
        nextRequest->setPath(marketsPath);
        nextRequest->setParameter("after", id);
        nextRequest->addHeader("Authorization", "Bearer " + std::string(traderToken));
        const auto next = send(client, nextRequest);
        REQUIRE(next->statusCode() == k200OK);
        CHECK(jsonBody(next)["items"].empty());
        {
            pqxx::read_transaction tx(schema.admin);
            constexpr auto selectHistorical =
                "SELECT price, quantity FROM orders WHERE market_id = $1";
            const auto historical = tx.exec(selectHistorical, pqxx::params{id}).one_row();
            CHECK(historical[0].as<std::string>().starts_with("10.000"));
            CHECK(historical[1].as<std::string>().starts_with("0.002"));
        }

        {
            pqxx::work tx(schema.admin);
            constexpr auto insertTestAssets =
                "INSERT INTO assets (symbol, name, decimals) "
                "SELECT 'TEST' || n, 'Test asset', 6 FROM generate_series(1, 99) AS n";
            constexpr auto insertTestAccounts =
                "INSERT INTO accounts (asset_id, account_type) "
                "SELECT id, 'SYSTEM' FROM assets WHERE symbol = 'TEST99'";
            tx.exec(insertTestAssets);
            tx.exec(insertTestAccounts);
            tx.commit();
        }
        const auto assetPage = call(Get, assetsPath, {}, k200OK, traderToken);
        REQUIRE(assetPage["items"].size() == 100);
        CHECK(assetPage["next_after"] == assetPage["items"][99]["id"]);
        auto nextAssets = drogon::HttpRequest::newHttpRequest();
        nextAssets->setMethod(Get);
        nextAssets->setPath(assetsPath);
        nextAssets->setParameter("after", assetPage["next_after"].asString());
        nextAssets->addHeader("Authorization", "Bearer " + std::string(traderToken));
        const auto lastPage = send(client, nextAssets);
        REQUIRE(lastPage->statusCode() == k200OK);
        const auto& last = jsonBody(lastPage);
        REQUIRE(last["items"].size() == 1);
        CHECK(last["items"][0]["symbol"].asString() == "TEST99");
        CHECK(last["next_after"].isNull());
        admin(
            Put,
            std::string(assetsPath) + "/" + last["items"][0]["id"].asString(),
            R"({"name":"Account asset","decimals":4})",
            k409Conflict
        );
    }

    void verifyAccountBlock(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const IssuedTokens& admin,
        const std::string& owner,
        const std::string& other
    ) {
        using namespace drogon;
        constexpr auto setup = R"sql(
            INSERT INTO assets VALUES (58101,'BLK','Blocked',8),(58102,'QBL','Quote',6),(58103,'BBL','Base',6);
            INSERT INTO markets VALUES
                (58101,58101,58102,1,1,1,'ACTIVE'),
                (58102,58103,58101,1,1,1,'ACTIVE');
        )sql";
        constexpr auto fund = R"sql(
            WITH funded AS (
                INSERT INTO accounts (user_id, asset_id, account_type, balance)
                VALUES ($1, 58101, 'USER', 50), ($1, 58102, 'USER', 50),
                       ($1, 58103, 'USER', 50), ($2, 58101, 'USER', 50),
                       (NULL, 58101, 'SYSTEM', 100)
                RETURNING id, user_id, asset_id
            )
            SELECT id FROM funded WHERE user_id = $1 AND asset_id = 58101
        )sql";
        pqxx::work tx(schema.admin);
        tx.exec(setup);
        const auto accounts = tx.exec(fund, pqxx::params{owner, other});
        const auto id = accounts.one_row_ref()[0].as<std::string>();
        tx.commit();

        auto change = [&](const IssuedTokens& actor, const std::string& user, bool blocked) {
            Json::Value body;
            body["user_id"] = user;
            body["account_id"] = id;
            body["blocked"] = blocked;
            const auto text = body.toStyledString();
            return send(
                       client,
                       Post,
                       "/api/v1/admin/accounts/block",
                       {.body = text, .access = actor.access}
            )
                ->statusCode();
        };
        constexpr auto bid =
            R"({"market_id":"58101","side":"BUY","order_type":"LIMIT","quantity":"2","price":"2"})";
        constexpr auto ask =
            R"({"market_id":"58102","side":"SELL","order_type":"LIMIT","quantity":"2","price":"3"})";
        auto order = [&](const IssuedTokens& actor, std::string_view body) {
            return send(client, Post, "/api/v1/orders", {.body = body, .access = actor.access});
        };

        auto checkState = [&](bool blocked) {
            const auto result = send(client, Get, "/api/v1/accounts", {.access = trader.access});
            REQUIRE(result->statusCode() == k200OK);
            const auto rows = jsonBody(result);
            for (const auto& row : rows) {
                if (row["id"].asString() == id) {
                    REQUIRE(row["blocked"].isBool());
                    CHECK(row["blocked"].asBool() == blocked);
                    CHECK(row["balance"].asString() == "50");
                    return;
                }
            }
            FAIL("Missing account");
        };

        REQUIRE(order(trader, bid)->statusCode() == k201Created);
        REQUIRE(order(trader, ask)->statusCode() == k201Created);
        CHECK(change(trader, owner, true) == k403Forbidden);
        CHECK(change(admin, other, true) == k404NotFound);
        checkState(false);
        REQUIRE(change(admin, owner, true) == k200OK);
        CHECK(change(admin, owner, true) == k200OK);
        checkState(true);
        constexpr auto verify = R"sql(
            SELECT count(*) FROM orders o JOIN reservations r ON r.order_id=o.id
            WHERE o.market_id IN (58101,58102) AND o.status='CANCELED'
              AND r.remaining_amount=0 AND r.status='RELEASED'
        )sql";
        {
            pqxx::read_transaction check(schema.admin);
            CHECK(check.exec(verify).one_row_ref()[0].as<int>() == 2);
        }
        for (const auto body : {bid, ask}) {
            const auto rejected = order(trader, body);
            REQUIRE(rejected->statusCode() == k409Conflict);
            CHECK(jsonBody(rejected)["code"].asString() == "ACCOUNT_BLOCKED");
        }
        for (const auto direction : {"DEPOSIT", "WITHDRAW"}) {
            const auto body = std::string{R"({"asset_id":"58101","amount":"1","direction":")"} +
                              direction + R"("})";
            const auto response = send(
                client,
                Post,
                "/api/v1/transfers",
                {.body = body, .access = trader.access, .key = direction}
            );
            CHECK(response->statusCode() == k409Conflict);
        }
        constexpr auto cross =
            R"({"market_id":"58101","side":"SELL","order_type":"LIMIT","quantity":"1","price":"2"})";
        const auto resting = order(admin, cross);
        REQUIRE(resting->statusCode() == k201Created);
        CHECK(jsonBody(resting)["status"].asString() == "OPEN");
        REQUIRE(change(admin, owner, false) == k200OK);
        checkState(false);
        const auto resumed = order(trader, bid);
        REQUIRE(resumed->statusCode() == k201Created);
        CHECK(jsonBody(resumed)["status"].asString() == "PARTIALLY_FILLED");
    }

    void verifyAccounts(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const IssuedTokens& admin,
        const std::string& traderId,
        const std::string& adminId
    ) {
        constexpr auto path = "/api/v1/accounts";
        CHECK(send(client, drogon::Get, path)->statusCode() == drogon::k401Unauthorized);
        const auto empty = send(client, drogon::Get, path, {.access = trader.access});
        REQUIRE(jsonBody(empty).isArray());
        CHECK(jsonBody(empty).empty());
        {
            pqxx::work tx(schema.admin);
            constexpr auto insertAsset = R"sql(
                INSERT INTO assets (symbol, name, decimals)
                VALUES ('USD', 'Dollar', 2)
                RETURNING id
            )sql";
            constexpr auto insertAccounts = R"sql(
                INSERT INTO accounts (user_id, asset_id, account_type, balance)
                VALUES ($1, $3, 'USER', 1.25), ($2, $3, 'USER', 7), (NULL, $3, 'SYSTEM', 20)
            )sql";
            const auto rows = tx.exec(insertAsset);
            const auto assetId = rows.one_row_ref()[0].as<std::string>();
            tx.exec(insertAccounts, pqxx::params{traderId, adminId, assetId});
            tx.commit();
        }
        auto get = [&](const std::string& access, const std::string& owner) {
            auto req = drogon::HttpRequest::newHttpRequest();
            req->setMethod(drogon::Get);
            req->setPath(path);
            req->setParameter("user_id", owner);
            req->addHeader("Authorization", "Bearer " + access);
            return send(client, req);
        };
        const auto own = send(client, drogon::Get, path, {.access = trader.access});
        REQUIRE(own->statusCode() == drogon::k200OK);
        REQUIRE(jsonBody(own).size() == 1);
        CHECK(jsonBody(own)[0]["available"].asString() == "1.25");
        CHECK(get(trader.access, adminId)->statusCode() == drogon::k403Forbidden);
        CHECK(get(trader.access, "bad")->statusCode() == drogon::k400BadRequest);
        const auto allowed = get(admin.access, traderId);
        REQUIRE(allowed->statusCode() == drogon::k200OK);
        CHECK(jsonBody(allowed) == jsonBody(own));
    }

    void verifyTransfers(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const IssuedTokens& admin
    ) {
        using namespace drogon;
        constexpr auto path = "/api/v1/transfers";

        auto preflight = HttpRequest::newHttpRequest();
        preflight->setMethod(Options);
        preflight->setPath(path);
        preflight->addHeader("Origin", std::string(allowedOrigin));
        preflight->addHeader("Access-Control-Request-Method", "POST");
        preflight->addHeader(
            "Access-Control-Request-Headers",
            "idempotency-key, authorization, content-type"
        );
        CHECK(send(client, preflight)->statusCode() == k204NoContent);

        const auto asset = [&] {
            pqxx::read_transaction tx(schema.admin);
            constexpr auto selectAsset = "SELECT id FROM assets WHERE symbol = 'USD'";
            return tx.exec(selectAsset).one_row_ref()[0].as<std::string>();
        }();
        const auto body =
            "{\"asset_id\":\"" + asset + "\",\"direction\":\"DEPOSIT\",\"amount\":\"5.00\"}";

        CHECK(
            send(client, Post, path, {.body = body, .key = "payment"})->statusCode() ==
            k401Unauthorized
        );
        CHECK(
            send(client, Post, path, {.body = body, .access = trader.access})->statusCode() ==
            k400BadRequest
        );

        const auto deposit =
            send(client, Post, path, {.body = body, .access = trader.access, .key = "payment"});
        REQUIRE(deposit->statusCode() == k201Created);

        const auto repeated =
            send(client, Post, path, {.body = body, .access = trader.access, .key = "payment"});
        REQUIRE(repeated->statusCode() == k201Created);
        CHECK(jsonBody(deposit) == jsonBody(repeated));
        CHECK(jsonBody(deposit)["status"].asString() == "COMPLETED");

        const auto withdrawal =
            "{\"asset_id\":\"" + asset + "\",\"direction\":\"WITHDRAW\",\"amount\":\"7\"}";

        const auto conflict = send(
            client,
            Post,
            path,
            {.body = withdrawal, .access = trader.access, .key = "payment"}
        );
        CHECK(conflict->statusCode() == k409Conflict);

        const auto rejected = send(
            client,
            Post,
            path,
            {.body = withdrawal, .access = trader.access, .key = "no-funds"}
        );
        CHECK(rejected->statusCode() == k422UnprocessableEntity);

        const auto own = send(client, Get, path, {.access = trader.access});
        REQUIRE(own->statusCode() == k200OK);

        const auto& items = jsonBody(own)["items"];
        REQUIRE(items.size() == 2);
        CHECK(items[0]["status"].asString() == "REJECTED");
        CHECK(items[1] == jsonBody(deposit));

        const auto other = send(client, Get, path, {.access = admin.access});
        REQUIRE(other->statusCode() == k200OK);
        CHECK(jsonBody(other)["items"].empty());
    }

    void verifyOrders(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& buyer,
        const IssuedTokens& seller,
        const std::string& buyerId,
        const std::string& sellerId
    ) {
        using namespace drogon;
        constexpr auto path = "/api/v1/orders";

        {
            constexpr auto insertAssets = R"sql(
                INSERT INTO assets VALUES
                    (900, 'TXB', 'Trade Base', 8),
                    (901, 'TXQ', 'Trade Quote', 6)
            )sql";
            constexpr auto insertMarket = R"sql(
                INSERT INTO markets VALUES (900, 900, 901, 0.01, 0.001, 0.005, 'ACTIVE')
            )sql";
            constexpr auto insertAccounts = R"sql(
                INSERT INTO accounts (user_id, asset_id, account_type, balance) VALUES
                    ($1, 901, 'USER', 10),
                    ($2, 900, 'USER', 0.035)
            )sql";

            pqxx::work tx(schema.admin);
            tx.exec(insertAssets);
            tx.exec(insertMarket);
            tx.exec(insertAccounts, pqxx::params{buyerId, sellerId});
            tx.commit();
        }

        auto post = [&](std::string_view token, std::string_view body, HttpStatusCode expected) {
            const auto response = send(client, Post, path, {.body = body, .access = token});
            REQUIRE(response->statusCode() == expected);
            return jsonBody(response);
        };

        auto get = [&](std::string_view token, const std::string& id) {
            return send(client, Get, std::string(path) + "/" + id, {.access = token});
        };

        CHECK(send(client, Get, path)->statusCode() == k401Unauthorized);

        const auto initial = send(client, Get, path, {.access = buyer.access});
        REQUIRE(initial->statusCode() == k200OK);
        const auto previous = jsonBody(initial)["items"];

        const auto invalid = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.02"})",
            k422UnprocessableEntity
        );
        CHECK(invalid["code"].asString() == "INVALID_ORDER");

        const auto empty = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.02","max_quote_amount":"2","request_key":"ioc-1"})",
            k201Created
        );
        CHECK(empty["status"].asString() == "CANCELED");
        CHECK_FALSE(empty["matching_pending"].asBool());

        const auto replay = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.020","max_quote_amount":"2.00","request_key":"ioc-1"})",
            k201Created
        );
        CHECK(replay["id"] == empty["id"]);
        CHECK(replay["status"].asString() == "CANCELED");
        const auto conflict = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.02","max_quote_amount":"3","request_key":"ioc-1"})",
            k409Conflict
        );
        CHECK(conflict["code"].asString() == "ORDER_REQUEST_CONFLICT");
        post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.02","max_quote_amount":"2","request_key":""})",
            k400BadRequest
        );
        const auto rejected = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"LIMIT","quantity":"0.5","price":"100"})",
            k422UnprocessableEntity
        );
        CHECK(rejected["code"].asString() == "INSUFFICIENT_FUNDS");

        const auto ask = post(
            seller.access,
            R"({"market_id":"900","side":"SELL","order_type":"LIMIT","quantity":"0.02","price":"100","request_key":"ioc-1"})",
            k201Created
        );
        CHECK(ask["status"].asString() == "OPEN");
        CHECK_FALSE(ask["matching_pending"].asBool());
        const auto askId = ask["id"].asString();

        const auto limit = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"LIMIT","quantity":"0.01","price":"110"})",
            k201Created
        );
        CHECK(limit["status"].asString() == "FILLED");

        const auto partial = get(seller.access, askId);
        REQUIRE(partial->statusCode() == k200OK);
        CHECK(jsonBody(partial)["status"].asString() == "PARTIALLY_FILLED");
        CHECK(get(buyer.access, askId)->statusCode() == k404NotFound);

        const auto market = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.02","max_quote_amount":"1.1"})",
            k201Created
        );
        CHECK(market["status"].asString() == "CANCELED");
        CHECK(market["filled_quantity"].asString() == "0.01");

        const auto filled = get(seller.access, askId);
        REQUIRE(filled->statusCode() == k200OK);
        CHECK(jsonBody(filled)["status"].asString() == "FILLED");

        const auto history = send(client, Get, path, {.access = buyer.access});
        REQUIRE(history->statusCode() == k200OK);
        const auto items = jsonBody(history)["items"];
        REQUIRE(items.size() == previous.size() + 3);
        CHECK(items[0] == market);
        CHECK(items[1] == limit);
        CHECK(items[2] == empty);
        for (Json::ArrayIndex i = 0; i < previous.size(); ++i) {
            CHECK(items[i + 3] == previous[i]);
        }
        CHECK(jsonBody(history)["next_before"].isNull());

        // На втором уровне бюджета хватает на три шага, остаток 0.01 освобождается.
        const auto first = post(
            seller.access,
            R"({"market_id":"900","side":"SELL","order_type":"LIMIT","quantity":"0.005","price":"100"})",
            k201Created
        );
        const auto second = post(
            seller.access,
            R"({"market_id":"900","side":"SELL","order_type":"LIMIT","quantity":"0.005","price":"110"})",
            k201Created
        );
        const auto capped = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.01","max_quote_amount":"0.84"})",
            k201Created
        );
        CHECK(capped["status"].asString() == "CANCELED");
        CHECK(capped["filled_quantity"].asString() == "0.008");
        CHECK_FALSE(capped["matching_pending"].asBool());
        CHECK(
            jsonBody(get(seller.access, first["id"].asString()))["status"].asString() == "FILLED"
        );

        const auto maker = jsonBody(get(seller.access, second["id"].asString()));
        CHECK(maker["remaining_quantity"].asString() == "0.002");

        const auto bid = post(
            buyer.access,
            R"({"market_id":"900","side":"BUY","order_type":"LIMIT","quantity":"0.007","price":"110"})",
            k201Created
        );
        CHECK(bid["status"].asString() == "PARTIALLY_FILLED");
        CHECK_FALSE(bid["matching_pending"].asBool());

        const auto sold = post(
            buyer.access,
            R"({"market_id":"900","side":"SELL","order_type":"MARKET","quantity":"0.005"})",
            k201Created
        );
        CHECK(sold["status"].asString() == "CANCELED");
        CHECK(sold["filled_quantity"].asString() == "0");

        const auto sale = post(
            seller.access,
            R"({"market_id":"900","side":"SELL","order_type":"MARKET","quantity":"0.005"})",
            k201Created
        );
        CHECK(sale["status"].asString() == "FILLED");
        CHECK(sale["filled_quantity"].asString() == "0.005");
        CHECK(jsonBody(get(buyer.access, bid["id"].asString()))["status"].asString() == "FILLED");

        constexpr auto verifyTotals = R"sql(
            SELECT
                (SELECT COUNT(*) FROM trades WHERE market_id = 900) = 6,
                (
                    SELECT COUNT(*)
                    FROM reservations AS r
                    JOIN orders AS o ON o.id = r.order_id
                    WHERE o.market_id = 900
                ) = 10,
                NOT EXISTS (
                    SELECT FROM reservations AS r
                    JOIN orders AS o ON o.id = r.order_id
                    WHERE o.market_id = 900 AND r.status = 'ACTIVE'
                ),
                (SELECT balance FROM accounts WHERE user_id = $1 AND asset_id = 901) = 6.4,
                (SELECT balance FROM accounts WHERE user_id = $2 AND asset_id = 901) = 3.6,
                (SELECT balance FROM accounts WHERE user_id = $1 AND asset_id = 900) = 0.035,
                (SELECT balance FROM accounts WHERE user_id = $2 AND asset_id = 900) = 0
        )sql";

        pqxx::nontransaction check(schema.admin);
        const auto totals = check.exec(verifyTotals, pqxx::params{buyerId, sellerId});
        for (const auto& value : totals.one_row_ref()) {
            CHECK(value.as<bool>());
        }
    }

    struct OrderOpenFilterSeed {
            std::string openId;
            std::string partialId;
            std::string otherOpenId;
    };

    Json::Value readOrderOpenFilterPage(
        const drogon::HttpClientPtr& client,
        const std::string& query,
        const IssuedTokens& tokens
    ) {
        using namespace drogon;
        constexpr auto path = "/api/v1/orders";
        const auto response = send(client, Get, path + query, {.access = tokens.access});
        REQUIRE(response->statusCode() == k200OK);
        return jsonBody(response);
    }

    bool hasOrderId(const Json::Value& items, const std::string& id) {
        for (const auto& item : items) {
            if (item["id"].asString() == id) {
                return true;
            }
        }
        return false;
    }

    OrderOpenFilterSeed seedOrderOpenFilter(
        test::IdentitySchema& schema,
        const std::string& traderId,
        const std::string& otherId
    ) {
        constexpr auto createMarket = R"sql(
            INSERT INTO assets (id, symbol, name, decimals) VALUES
                (902, 'OHB', 'History Base', 8),
                (903, 'OHQ', 'History Quote', 6);
            INSERT INTO markets VALUES (902, 902, 903, 0.01, 0.001, 0.005, 'ACTIVE')
        )sql";
        constexpr auto insertOpenOrder = R"sql(
            INSERT INTO orders (
                user_id, market_id, side, order_type, status, quantity,
                filled_quantity, price, matching_pending, created_at
            )
            VALUES (
                $1, 902, 'SELL', 'LIMIT', 'OPEN', 0.01, 0, 10, false,
                '2000-01-01 00:00:00+00'
            )
            RETURNING id
        )sql";
        constexpr auto insertPartialOrder = R"sql(
            INSERT INTO orders (
                user_id, market_id, side, order_type, status, quantity,
                filled_quantity, price, matching_pending, created_at
            )
            VALUES (
                $1, 902, 'SELL', 'LIMIT', 'PARTIALLY_FILLED', 0.01, 0.004, 9, false,
                '2000-01-02 00:00:00+00'
            )
            RETURNING id
        )sql";
        constexpr auto insertOtherOpenOrder = R"sql(
            INSERT INTO orders (
                user_id, market_id, side, order_type, status, quantity,
                filled_quantity, price, matching_pending, created_at
            )
            VALUES (
                $1, 902, 'SELL', 'LIMIT', 'OPEN', 0.01, 0, 10, false,
                '2099-12-31 23:00:00+00'
            )
            RETURNING id
        )sql";
        constexpr auto insertClosedOrders = R"sql(
            INSERT INTO orders (
                user_id, market_id, side, order_type, status, quantity,
                filled_quantity, price, matching_pending, created_at
            )
            SELECT
                $1::bigint, 902, 'SELL', 'LIMIT',
                CASE g % 3
                    WHEN 0 THEN 'FILLED'
                    WHEN 1 THEN 'CANCELED'
                    ELSE 'REJECTED'
                END,
                0.01,
                CASE WHEN g % 3 = 0 THEN 0.01 ELSE 0 END,
                10, false,
                TIMESTAMPTZ '2099-01-01 00:00:00+00' + g * INTERVAL '1 second'
            FROM generate_series(1, 51) AS g
        )sql";

        OrderOpenFilterSeed seed;
        pqxx::work tx(schema.admin);
        tx.exec(createMarket);
        seed.openId =
            tx.exec(insertOpenOrder, pqxx::params{traderId}).one_row()[0].as<std::string>();
        seed.partialId =
            tx.exec(insertPartialOrder, pqxx::params{traderId}).one_row()[0].as<std::string>();
        seed.otherOpenId =
            tx.exec(insertOtherOpenOrder, pqxx::params{otherId}).one_row()[0].as<std::string>();
        tx.exec(insertClosedOrders, pqxx::params{traderId});
        tx.commit();
        return seed;
    }

    void verifyOpenFilterDefaultView(
        const drogon::HttpClientPtr& client,
        const IssuedTokens& trader,
        const OrderOpenFilterSeed& seed
    ) {
        const auto legacy = readOrderOpenFilterPage(client, "", trader);
        REQUIRE(legacy["items"].size() == 50);
        CHECK(legacy["next_before"].isString());
        for (const auto& item : legacy["items"]) {
            CHECK(item["status"].asString() != "OPEN");
        }
        // Регрессия: старый открытый ордер не виден за полной страницей закрытых.
        CHECK_FALSE(hasOrderId(legacy["items"], seed.openId));
        CHECK_FALSE(hasOrderId(legacy["items"], seed.partialId));

        const auto explicitFalse = readOrderOpenFilterPage(client, "?open_only=false", trader);
        CHECK(explicitFalse == legacy);
    }

    void verifyOpenFilterActiveView(
        const drogon::HttpClientPtr& client,
        const IssuedTokens& trader,
        const IssuedTokens& other,
        const OrderOpenFilterSeed& seed
    ) {
        const auto active = readOrderOpenFilterPage(client, "?open_only=true", trader);
        REQUIRE(active["items"].size() == 2);
        CHECK(active["items"][0]["id"].asString() == seed.partialId);
        CHECK(active["items"][0]["status"].asString() == "PARTIALLY_FILLED");
        CHECK(active["items"][1]["id"].asString() == seed.openId);
        CHECK(active["items"][1]["status"].asString() == "OPEN");
        CHECK(active["next_before"].isNull());
        for (const auto* field :
             {"id",
              "market_id",
              "side",
              "order_type",
              "status",
              "quantity",
              "filled_quantity",
              "remaining_quantity",
              "price",
              "created_at",
              "updated_at",
              "matching_pending"}) {
            CHECK(active["items"][1].isMember(field));
        }

        const auto otherActive = readOrderOpenFilterPage(client, "?open_only=true", other);
        REQUIRE(otherActive["items"].size() == 1);
        CHECK(otherActive["items"][0]["id"].asString() == seed.otherOpenId);
    }

    void verifyOpenFilterInvalidQuery(
        const drogon::HttpClientPtr& client,
        const IssuedTokens& trader
    ) {
        using namespace drogon;
        constexpr auto path = "/api/v1/orders";
        const auto invalidQuery =
            send(client, Get, std::string(path) + "?open_only=yes", {.access = trader.access});
        REQUIRE(invalidQuery->statusCode() == k400BadRequest);
        CHECK(jsonBody(invalidQuery)["code"].asString() == "INVALID_QUERY");
    }

    void verifyOpenFilterPagination(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& other,
        const std::string& otherId
    ) {
        constexpr auto addPagedOrders = R"sql(
            INSERT INTO orders (
                user_id, market_id, side, order_type, status, quantity,
                filled_quantity, price, matching_pending, created_at
            )
            SELECT
                $1::bigint, 902, 'SELL', 'LIMIT',
                CASE
                    WHEN g % 4 = 0 THEN
                        CASE g % 3
                            WHEN 0 THEN 'FILLED'
                            WHEN 1 THEN 'CANCELED'
                            ELSE 'REJECTED'
                        END
                    WHEN g % 5 = 0 THEN 'PARTIALLY_FILLED'
                    ELSE 'OPEN'
                END,
                0.01,
                CASE
                    WHEN g % 4 = 0 AND g % 3 = 0 THEN 0.01
                    WHEN g % 4 <> 0 AND g % 5 = 0 THEN 0.004
                    ELSE 0
                END,
                10, false,
                TIMESTAMPTZ '2030-01-01 00:00:00+00' + g * INTERVAL '1 minute'
            FROM generate_series(1, 75) AS g
        )sql";
        {
            pqxx::work tx(schema.admin);
            tx.exec(addPagedOrders, pqxx::params{otherId});
            tx.commit();
        }

        constexpr auto selectExpected = R"sql(
            SELECT id
            FROM orders
            WHERE user_id = $1::bigint AND status IN ('OPEN', 'PARTIALLY_FILLED')
            ORDER BY created_at DESC, id DESC
        )sql";
        pqxx::nontransaction expectedTx(schema.admin);
        const auto expectedRows = expectedTx.exec(selectExpected, pqxx::params{otherId});
        std::vector<std::string> expected;
        expected.reserve(expectedRows.size());
        for (const auto row : expectedRows) {
            expected.push_back(row[0].as<std::string>());
        }
        REQUIRE(expected.size() > 50);

        const auto firstPage = readOrderOpenFilterPage(client, "?open_only=true", other);
        REQUIRE(firstPage["items"].size() == 50);
        REQUIRE(firstPage["next_before"].isString());
        std::vector<std::string> collected;
        collected.reserve(expected.size());
        for (const auto& item : firstPage["items"]) {
            collected.push_back(item["id"].as<std::string>());
        }
        const auto cursor = firstPage["next_before"].asString();
        const auto secondPage =
            readOrderOpenFilterPage(client, "?open_only=true&before=" + cursor, other);
        REQUIRE(firstPage["items"].size() + secondPage["items"].size() == expected.size());
        CHECK(secondPage["next_before"].isNull());
        for (const auto& item : secondPage["items"]) {
            collected.push_back(item["id"].as<std::string>());
        }
        CHECK(collected == expected);
    }

    void verifyOrderOpenFilter(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const IssuedTokens& other,
        const std::string& traderId,
        const std::string& otherId
    ) {
        const auto seed = seedOrderOpenFilter(schema, traderId, otherId);
        verifyOpenFilterDefaultView(client, trader, seed);
        verifyOpenFilterActiveView(client, trader, other, seed);
        verifyOpenFilterInvalidQuery(client, trader);
        verifyOpenFilterPagination(client, schema, other, otherId);
    }

    void verifyMarketData(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const std::string& traderId
    ) {
        using namespace drogon;
        constexpr auto market = "/api/v1/markets/900";
        constexpr auto otherMarket = "/api/v1/markets/901/order-book";
        constexpr auto trades = "/api/v1/markets/900/trades";
        auto read = [&](const std::string& path, HttpStatusCode expected = k200OK) {
            const auto response = send(client, Get, path, {.access = trader.access});
            REQUIRE(response->statusCode() == expected);
            return jsonBody(response);
        };

        CHECK(send(client, Get, trades)->statusCode() == k401Unauthorized);
        CHECK(read("/api/v1/markets/10000/ticker", k404NotFound)["code"] == "MARKET_NOT_FOUND");
        CHECK(
            read(std::string(market) + "/order-book?depth=101", k400BadRequest)["code"] ==
            "INVALID_QUERY"
        );

        const auto empty = read(std::string(market) + "/order-book");
        CHECK(empty["bids"].isArray());
        CHECK(empty["asks"].isArray());
        CHECK(empty["bids"].empty());
        CHECK(empty["asks"].empty());
        CHECK(empty["best_bid"].isNull());
        CHECK(empty["best_ask"].isNull());
        CHECK(empty["spread"].isNull());

        constexpr auto createBookMarket = R"sql(
            INSERT INTO markets VALUES (901, 901, 900, 0.01, 0.001, 0.005, 'ACTIVE')
        )sql";
        constexpr auto createBookOrders = R"sql(
            INSERT INTO orders (user_id, market_id, side, order_type, status, quantity,
                filled_quantity, price, matching_pending)
            VALUES
                ($1, 901, 'BUY', 'LIMIT', 'OPEN', 0.010, 0, 90, false),
                ($1, 901, 'BUY', 'LIMIT', 'OPEN', 0.015, 0, 95, false),
                ($1, 901, 'BUY', 'LIMIT', 'PARTIALLY_FILLED', 0.010, 0.002, 95, false),
                ($1, 901, 'SELL', 'LIMIT', 'OPEN', 0.020, 0, 105, false),
                ($1, 901, 'SELL', 'LIMIT', 'OPEN', 0.020, 0, 106, false),
                ($1, 901, 'SELL', 'LIMIT', 'OPEN', 0.007, 0, 96, true),
                ($1, 901, 'SELL', 'LIMIT', 'CANCELED', 0.007, 0, 99, false)
        )sql";
        {
            pqxx::work tx(schema.admin);
            tx.exec(createBookMarket);
            tx.exec(createBookOrders, pqxx::params{traderId});
            tx.commit();
        }

        constexpr auto cancelBestAsk = R"sql(
            UPDATE orders SET status = 'CANCELED' WHERE market_id = 901 AND price = 105
        )sql";
        {
            pqxx::work tx(schema.admin);
            tx.exec(cancelBestAsk);
            const auto book = read(std::string(otherMarket) + "?depth=1");
            REQUIRE(book["bids"].size() == 1);
            REQUIRE(book["asks"].size() == 1);
            CHECK(book["bids"][0]["price"] == "95");
            CHECK(book["bids"][0]["quantity"] == "0.023");
            CHECK(book["asks"][0]["price"] == "105");
            CHECK(book["best_bid"] == "95");
            CHECK(book["best_ask"] == "105");
            CHECK(book["spread"] == "10");
            CHECK(book["last_price"].isNull());
            tx.commit();
        }

        const auto afterCancel = read(otherMarket);
        REQUIRE(afterCancel["bids"].size() == 2);
        CHECK(afterCancel["bids"][1]["price"] == "90");
        REQUIRE(afterCancel["asks"].size() == 1);
        CHECK(afterCancel["asks"][0]["price"] == "106");
        CHECK(read("/api/v1/markets/901/ticker")["spread"] == "11");
        // Даже записанная строка сделки не попадает в выдачу без расчёта Ledger.
        constexpr auto insertUnsettledTrade = R"sql(
            INSERT INTO trades (market_id, buy_order_id, sell_order_id, price, quantity)
            SELECT 901, bid.id, ask.id, 106, 0.005
            FROM orders AS bid
            CROSS JOIN orders AS ask
            WHERE bid.market_id = 901 AND bid.price = 90
                AND ask.market_id = 901 AND ask.price = 106
        )sql";
        {
            pqxx::work tx(schema.admin);
            REQUIRE(tx.exec(insertUnsettledTrade).affected_rows() == 1);
            tx.commit();
        }

        CHECK(read("/api/v1/markets/901/ticker")["last_price"].isNull());
        CHECK(read("/api/v1/markets/901/trades")["items"].empty());

        const auto first = read(std::string(trades) + "?limit=2");
        REQUIRE(first["items"].size() == 2);
        REQUIRE(first["next_before"].isString());
        const auto cursor = first["next_before"].asString();
        const auto second = read(std::string(trades) + "?before=" + cursor);
        REQUIRE(second["items"].size() == 4);
        CHECK(second["next_before"].isNull());
        CHECK(
            read(std::string(trades) + "?before=999999", k400BadRequest)["code"] == "INVALID_CURSOR"
        );

        constexpr auto sqlHistory = R"sql(
            SELECT id::text, trim_scale(price)::text, trim_scale(quantity)::text
            FROM trades WHERE market_id = 900 ORDER BY executed_at DESC, id DESC
        )sql";
        pqxx::nontransaction tx(schema.admin);
        const auto expected = tx.exec(sqlHistory);
        REQUIRE(expected.size() == 6);
        Json::ArrayIndex i = 0;
        for (const auto row : expected) {
            const auto& item = i < 2 ? first["items"][i] : second["items"][i - 2];
            CHECK(item["id"] == row[0].as<std::string>());
            CHECK(item["price"] == row[1].as<std::string>());
            CHECK(item["quantity"] == row[2].as<std::string>());
            ++i;
        }
        const auto& latest = first["items"][0];
        CHECK(read(std::string(market) + "/ticker")["last_price"] == latest["price"]);
        const auto timestamp = latest["executed_at"].asString();
        CHECK_FALSE(read(std::string(trades) + "?from=" + timestamp)["items"].empty());
        CHECK(read(std::string(trades) + "?to=" + timestamp)["items"].size() < expected.size());
    }

    void verifyCandles(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader
    ) {
        using namespace drogon;
        // Две сделки на границе минуты имеют одинаковое время и разные цены.
        constexpr auto setExecutionTimes = R"sql(
            WITH history AS (
                SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS ordinal
                FROM trades WHERE market_id = 900
            )
            UPDATE trades AS t
            SET executed_at = TIMESTAMPTZ '2025-01-01 00:00:00+00' +
                CASE
                    WHEN h.ordinal < 3 THEN INTERVAL '-1 microsecond'
                    WHEN h.ordinal <= 4 THEN INTERVAL '0 seconds'
                    WHEN h.ordinal = 5 THEN INTERVAL '2 minutes'
                    ELSE INTERVAL '3 minutes'
                END
            FROM history AS h WHERE t.id = h.id
        )sql";
        {
            pqxx::work tx(schema.admin);
            REQUIRE(tx.exec(setExecutionTimes).affected_rows() == 6);
            tx.commit();
        }

        const auto read = [&](std::string_view query, HttpStatusCode status = k200OK) {
            const auto path = std::string("/api/v1/markets/900/candles?") + std::string(query);
            const auto response = send(client, Get, path, {.access = trader.access});
            REQUIRE(response->statusCode() == status);
            return jsonBody(response);
        };
        const auto bars =
            read("interval=1m&from=2025-01-01T00:00:00Z&to=2025-01-01T00:03:00Z")["items"];
        REQUIRE(bars.size() == 2);
        CHECK(bars[0]["start"] == "2025-01-01T00:00:00.000000Z");
        CHECK(bars[0]["open"] == "100");
        CHECK(bars[0]["low"] == "100");
        CHECK(bars[0]["high"] == "110");
        CHECK(bars[0]["close"] == "110");
        CHECK(bars[0]["volume"] == "0.008");
        CHECK(bars[1]["start"] == "2025-01-01T00:02:00.000000Z");
        CHECK(bars[1]["volume"] == "0.002");

        const auto partial =
            read("interval=5m&from=2025-01-01T00:00:01Z&to=2025-01-01T00:03:01Z")["items"];
        REQUIRE(partial.size() == 1);
        CHECK(partial[0]["volume"] == "0.007");
        CHECK(partial[0]["start"] == bars[0]["start"]);
        CHECK(
            read("interval=1m&from=2025-01-01T00:01:00Z&to=2025-01-01T00:02:00Z")["items"].empty()
        );
        read("interval=1m&from=2025-01-01T00:00:00Z&to=2025-01-01T08:20:00Z");
        read("interval=1m&from=2025-01-01T00:00:01Z&to=2025-01-01T08:20:01Z", k400BadRequest);
        read("interval=2m&from=2025-01-01T00:00:00Z&to=2025-01-01T00:01:00Z", k400BadRequest);
        read("interval=1h&from=2025-01-01T00:00:00Z&to=2025-01-01T00:00:00Z", k400BadRequest);
        read("interval=1d", k400BadRequest);
    }

    void verifyReportBook(const auto& read, pqxx::read_transaction& reference) {
        const auto book = read("book?market_id=8101");
        REQUIRE(book.size() == 1);
        CHECK(book[0]["spread"] == "15");
        CHECK(book[0]["bid_depth"] == "3");
        CHECK(book[0]["ask_depth"] == "2");

        constexpr auto bookTotals = R"sql(
            SELECT trim_scale(ask.price - bid.price) AS spread,
                trim_scale(bid.quantity - bid.filled_quantity) AS bid_depth,
                trim_scale(ask.quantity - ask.filled_quantity) AS ask_depth
            FROM orders AS bid CROSS JOIN orders AS ask
            WHERE bid.id = 8104 AND ask.id = 8103
        )sql";
        const auto depth = reference.exec(bookTotals).one_row();
        CHECK(book[0]["spread"].asString() == depth["spread"].as<std::string>());
        CHECK(book[0]["bid_depth"].asString() == depth["bid_depth"].as<std::string>());
        CHECK(book[0]["ask_depth"].asString() == depth["ask_depth"].as<std::string>());

        const auto bids = read("book?market_id=8102");
        REQUIRE(bids.size() == 1);
        CHECK(bids[0]["best_bid"] == "75");
        CHECK(bids[0]["bid_depth"] == "7");
        CHECK(bids[0]["best_ask"].isNull());
        CHECK(bids[0]["ask_depth"] == "0");
        CHECK(bids[0]["spread"].isNull());

        const auto empty = read("book?market_id=8103");
        REQUIRE(empty.size() == 1);
        CHECK(empty[0]["best_bid"].isNull());
        CHECK(empty[0]["best_ask"].isNull());
        CHECK(empty[0]["spread"].isNull());
        CHECK(empty[0]["bid_depth"] == "0");
        CHECK(empty[0]["ask_depth"] == "0");
    }

    void verifyReportTrades(
        const auto& read,
        pqxx::read_transaction& reference,
        const std::string& range
    ) {
        const auto trades = read("trades" + range);
        REQUIRE(trades.size() == 2);
        CHECK(trades[0]["market_id"] == "8101");
        CHECK(trades[0]["trade_count"] == "2");
        CHECK(trades[0]["volume"] == "4");
        CHECK(trades[0]["turnover"] == "430");
        CHECK(trades[0]["low"] == "100");
        CHECK(trades[0]["high"] == "110");
        CHECK(trades[0]["vwap"] == "107.5");
        CHECK(trades[1]["market_id"] == "8102");
        CHECK(trades[1]["volume"] == "2");
        CHECK(trades[1]["vwap"] == "80");

        // Эталон выбирает только известные рассчитанные сделки без соединения с журналом.
        constexpr auto tradeTotals = R"sql(
            SELECT COUNT(*) AS trade_count, trim_scale(SUM(quantity)) AS volume,
                trim_scale(SUM(price * quantity)) AS turnover,
                trim_scale(MIN(price)) AS low, trim_scale(MAX(price)) AS high,
                trim_scale(SUM(price * quantity) / SUM(quantity)) AS vwap
            FROM trades WHERE id IN (8101, 8102)
        )sql";
        const auto totals = reference.exec(tradeTotals).one_row();
        for (const auto& field : totals) {
            CHECK(trades[0][std::string{field.name()}].asString() == field.as<std::string>());
        }

        const auto next = read("trades" + range + "&limit=1&offset=1");
        REQUIRE(next.size() == 1);
        CHECK(next[0] == trades[1]);
        const auto filtered = read("trades" + range + "&market_id=8101");
        REQUIRE(filtered.size() == 1);
        CHECK(filtered[0] == trades[0]);
    }

    void verifyReportOrders(
        const auto& read,
        pqxx::read_transaction& reference,
        const std::string& range
    ) {
        constexpr auto closedOrders = R"sql(
            SELECT COUNT(*) AS count, trim_scale(EXTRACT(EPOCH FROM AVG(updated_at - created_at))) AS age
            FROM orders WHERE id IN (8101, 8102, 8110, 8111)
        )sql";
        const auto closed = reference.exec(closedOrders).one_row();
        const auto orders = read("orders" + range + "&market_id=8101");
        REQUIRE(orders.size() == 4);
        CHECK(orders[0]["status"] == "CANCELED");
        CHECK(orders[0]["avg_lifetime_seconds"] == "4");
        CHECK(orders[1]["status"] == "FILLED");
        CHECK(orders[1]["order_count"] == "4");
        CHECK(orders[1]["avg_lifetime_seconds"] == "11.5");
        CHECK(orders[1]["order_count"].asString() == closed["count"].as<std::string>());
        CHECK(orders[1]["avg_lifetime_seconds"].asString() == closed["age"].as<std::string>());
    }

    void verifyReportTransfers(
        const auto& read,
        pqxx::read_transaction& reference,
        const std::string& range
    ) {
        constexpr auto depositTotals = R"sql(
            SELECT COUNT(*) AS count, trim_scale(SUM(amount)) AS amount
            FROM fund_transfers WHERE id IN (8101, 8102)
        )sql";
        const auto deposits = reference.exec(depositTotals).one_row();
        const auto transfers = read("transfers" + range);
        REQUIRE(transfers.size() == 2);
        CHECK(transfers[0]["asset_id"] == "8101");
        CHECK(transfers[0]["direction"] == "DEPOSIT");
        CHECK(transfers[0]["transfer_count"] == "2");
        CHECK(transfers[0]["amount"] == "8");
        CHECK(transfers[0]["transfer_count"].asString() == deposits["count"].as<std::string>());
        CHECK(transfers[0]["amount"].asString() == deposits["amount"].as<std::string>());
        CHECK(transfers[1]["asset_id"] == "8102");
        CHECK(transfers[1]["transfer_count"] == "1");
        CHECK(transfers[1]["amount"] == "9");
    }

    void verifyAnalytics(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const IssuedTokens& admin
    ) {
        using namespace drogon;
        test::seedAnalytics(schema.admin);
        pqxx::read_transaction reference(schema.admin);

        const std::string root = "/api/v1/admin/analytics/";
        const std::string range = "?interval=1m&from=2022-01-01T00:00:00Z&to=2022-01-01T00:03:00Z";
        CHECK(send(client, Get, root + "book")->statusCode() == k401Unauthorized);
        CHECK(
            send(client, Get, root + "book", {.access = trader.access})->statusCode() ==
            k403Forbidden
        );
        const auto read = [&](const std::string& path, HttpStatusCode expected = k200OK) {
            const auto response = send(client, Get, root + path, {.access = admin.access});
            REQUIRE(response->statusCode() == expected);
            return jsonBody(response)["items"];
        };

        read("book" + range, k400BadRequest);
        read("orders", k400BadRequest);
        read("book?limit=101", k400BadRequest);
        read("book?offset=-1", k400BadRequest);
        read("transfers" + range + "&market_id=1", k400BadRequest);

        verifyReportBook(read, reference);
        verifyReportTrades(read, reference, range);
        verifyReportOrders(read, reference, range);
        verifyReportTransfers(read, reference, range);
    }

    void verifyCancellation(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& owner,
        const IssuedTokens& other
    ) {
        using namespace drogon;
        constexpr auto orders = "/api/v1/orders";
        constexpr auto status = "/api/v1/markets/900/status";
        constexpr auto ask =
            R"({"market_id":"900","side":"SELL","order_type":"LIMIT","quantity":"0.01","price":"100"})";
        constexpr auto buy =
            R"({"market_id":"900","side":"BUY","order_type":"MARKET","quantity":"0.005","max_quote_amount":"1"})";
        auto place = [&](const IssuedTokens& trader, std::string_view body) {
            const auto response =
                send(client, Post, orders, {.body = body, .access = trader.access});
            REQUIRE(response->statusCode() == k201Created);
            return jsonBody(response);
        };
        auto path = [&](const Json::Value& order) {
            return std::string(orders) + "/" + order["id"].asString();
        };
        const auto partial = place(owner, ask);
        CHECK(place(other, buy)["status"].asString() == "FILLED");
        const auto url = path(partial);
        CHECK(send(client, Delete, url)->statusCode() == k401Unauthorized);
        // Имитируем незавершённое сопоставление, оставшееся после сбоя.
        constexpr auto setPending = "UPDATE orders SET matching_pending = $2 WHERE id = $1";
        const auto orderId = partial["id"].asString();
        {
            pqxx::nontransaction setup(schema.admin);
            setup.exec(setPending, pqxx::params{orderId, true});
        }
        const auto foreign = send(client, Delete, url, {.access = other.access});
        REQUIRE(foreign->statusCode() == k403Forbidden);
        CHECK(jsonBody(foreign)["code"].asString() == "NOT_OWNER");
        const auto pending = send(client, Delete, url, {.access = owner.access});
        REQUIRE(pending->statusCode() == k409Conflict);
        CHECK(jsonBody(pending)["code"].asString() == "INVALID_ORDER_STATE");
        {
            pqxx::nontransaction setup(schema.admin);
            setup.exec(setPending, pqxx::params{orderId, false});
        }
        const auto canceled = send(client, Delete, url, {.access = owner.access});
        REQUIRE(canceled->statusCode() == k200OK);
        CHECK(jsonBody(canceled)["filled_quantity"].asString() == "0.005");
        CHECK(jsonBody(canceled)["status"].asString() == "CANCELED");
        const auto repeated = send(client, Delete, url, {.access = owner.access});
        REQUIRE(repeated->statusCode() == k409Conflict);
        CHECK(jsonBody(repeated)["code"].asString() == "INVALID_ORDER_STATE");
        CHECK(place(other, buy)["status"].asString() == "CANCELED");

        constexpr auto verifyPartial = R"sql(
            SELECT r.status = 'RELEASED' AND r.remaining_amount = 0 AND r.amount = 0.01,
                a.balance = 0.03,
                (SELECT COUNT(*) FROM trades AS t
                    JOIN ledger_transactions AS l ON l.trade_id = t.id
                    JOIN ledger_entries AS e ON e.transaction_id = l.id
                    WHERE t.sell_order_id = r.order_id AND t.quantity = 0.005) = 4
            FROM reservations AS r
            JOIN accounts AS a ON a.id = r.account_id
            WHERE r.order_id = $1
        )sql";
        pqxx::nontransaction check(schema.admin);
        const auto row =
            check.exec(verifyPartial, pqxx::params{partial["id"].asString()}).one_row();
        CHECK(row[0].as<bool>());
        CHECK(row[1].as<bool>());
        CHECK(row[2].as<bool>());

        const auto resting = place(owner, ask);
        const auto second = place(owner, ask);
        constexpr auto stop = R"({"status":"INACTIVE"})";
        constexpr auto start = R"({"status":"ACTIVE"})";
        auto setStatus = [&](std::string_view body) {
            const auto response = send(client, Put, status, {.body = body, .access = other.access});
            REQUIRE(response->statusCode() == k200OK);
        };
        setStatus(stop);
        for (const auto& order : {resting, second}) {
            const auto response = send(client, Get, path(order), {.access = owner.access});
            CHECK(jsonBody(response)["status"].asString() == "CANCELED");
        }
        CHECK(
            send(client, Post, orders, {.body = ask, .access = owner.access})->statusCode() ==
            k422UnprocessableEntity
        );
        setStatus(start);
        CHECK(place(other, buy)["status"].asString() == "CANCELED");

        const auto port = drogon::app().getListeners().at(0).toPort();
        const auto concurrent = HttpClient::newHttpClient(
            "http://127.0.0.1:" + std::to_string(port),
            client->getLoop()
        );
        auto submit = [&](std::string_view body, const IssuedTokens& trader) {
            auto request = HttpRequest::newHttpRequest();
            request->setMethod(Post);
            request->setPath(orders);
            request->setContentTypeCode(CT_APPLICATION_JSON);
            request->setBody(std::string(body));
            request->addHeader("Authorization", "Bearer " + trader.access);
            return std::async(std::launch::async, [concurrent, request] {
                return concurrent->sendRequest(request, 5);
            });
        };
        constexpr auto smallAsk =
            R"({"market_id":"900","side":"SELL","order_type":"LIMIT","quantity":"0.005","price":"100"})";
        const auto racing = place(owner, smallAsk);
        auto matching = submit(buy, other);
        const auto cancel = send(client, Delete, path(racing), {.access = owner.access});
        const auto [result, market] = matching.get();
        REQUIRE(result == ReqResult::Ok);
        REQUIRE(market->statusCode() == k201Created);
        const bool filled = jsonBody(market)["status"].asString() == "FILLED";
        CHECK(cancel->statusCode() == (filled ? k409Conflict : k200OK));
        constexpr auto verifyRace = R"sql(
            SELECT r.status, r.remaining_amount = 0,
                (SELECT COUNT(*) FROM trades WHERE sell_order_id = r.order_id)
            FROM reservations AS r WHERE order_id = $1
        )sql";
        const auto outcome =
            check.exec(verifyRace, pqxx::params{racing["id"].asString()}).one_row();
        CHECK(outcome[0].as<std::string>() == (filled ? "CONSUMED" : "RELEASED"));
        CHECK(outcome[1].as<bool>());
        CHECK(outcome[2].as<int>() == (filled ? 1 : 0));

        auto admission = submit(smallAsk, owner);
        setStatus(stop);
        const auto [sent, response] = admission.get();
        REQUIRE(sent == ReqResult::Ok);
        const auto code = response->statusCode();
        const bool acceptedOrStopped = code == k201Created || code == k422UnprocessableEntity;
        REQUIRE(acceptedOrStopped);
        constexpr auto verifyStopped = R"sql(
            SELECT NOT EXISTS (
                SELECT FROM orders AS o LEFT JOIN reservations AS r ON r.order_id = o.id
                WHERE o.market_id = 900 AND
                    (o.status IN ('OPEN','PARTIALLY_FILLED') OR r.status = 'ACTIVE')
            )
        )sql";
        CHECK(check.exec(verifyStopped).one_row()[0].as<bool>());
    }

    void verifySimulation(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const IssuedTokens& trader,
        const IssuedTokens& admin
    ) {
        using namespace drogon;
        using namespace std::chrono_literals;
        const auto call =
            [&](const std::string& action, const IssuedTokens& tokens, HttpStatusCode expected) {
                const auto method = action == "state" ? Get : Post;
                const auto response =
                    send(client, method, "/api/v1/simulation/" + action, {.access = tokens.access});
                REQUIRE(response->statusCode() == expected);
                return jsonBody(response);
            };

        for (const auto action : {"state", "start", "pause", "resume", "stop"}) {
            call(action, trader, k403Forbidden);
        }

        CHECK(call("state", admin, k200OK)["state"] == "PAUSED");
        call("start", admin, k409Conflict);

        {
            constexpr auto configure = R"sql(
                INSERT INTO users (id, email, name, pwd_hash)
                VALUES (950, 'bot@simulation.test', 'Bot', '!');
                INSERT INTO accounts (user_id, asset_id, account_type, balance)
                VALUES (950, 900, 'USER', 1);
                UPDATE markets SET status = 'INACTIVE' WHERE id = 900;
                INSERT INTO simulation_markets (market_id, reference_price) VALUES (900, 100);
                INSERT INTO simulation_bots (user_id, market_id, strategy, buy_weight)
                VALUES (950, 900, 'MAKER', 0);
            )sql";
            pqxx::work tx(schema.admin);
            tx.exec(configure);
            tx.commit();
        }

        pqxx::nontransaction tx(schema.admin);
        const auto count = [&] {
            constexpr auto orders = "SELECT COUNT(*) FROM orders WHERE user_id = 950";
            return tx.exec(orders).one_row()[0].as<int>();
        };
        const auto waitForOrder = [&](int previous) {
            const auto deadline = std::chrono::steady_clock::now() + 3s;
            while (count() == previous && std::chrono::steady_clock::now() < deadline) {
                std::this_thread::sleep_for(10ms);
            }
            REQUIRE(count() > previous);
        };

        call("resume", admin, k422UnprocessableEntity);
        CHECK(call("state", admin, k200OK)["state"] == "PAUSED");

        constexpr auto activateMarket = "UPDATE markets SET status = 'ACTIVE' WHERE id = 900";
        constexpr auto blockBot = "UPDATE users SET status = 'BLOCKED' WHERE id = 950";
        constexpr auto activateBot = "UPDATE users SET status = 'ACTIVE' WHERE id = 950";
        tx.exec(activateMarket);
        tx.exec(blockBot);
        call("resume", admin, k422UnprocessableEntity);
        tx.exec(activateBot);

        CHECK(count() == 0);
        CHECK(call("resume", admin, k200OK)["state"] == "RUNNING");
        waitForOrder(0);
        call("resume", admin, k409Conflict);

        CHECK(call("pause", admin, k200OK)["state"] == "PAUSED");
        const auto paused = count();
        std::this_thread::sleep_for(250ms);
        CHECK(count() == paused);

        CHECK(call("resume", admin, k200OK)["state"] == "RUNNING");
        waitForOrder(paused);

        CHECK(call("stop", admin, k200OK)["state"] == "STOPPED");
        const auto stopped = count();
        CHECK(call("stop", admin, k200OK)["state"] == "STOPPED");
        call("pause", admin, k409Conflict);
        call("resume", admin, k409Conflict);
        std::this_thread::sleep_for(250ms);
        CHECK(count() == stopped);

        tx.exec(blockBot);
        call("start", admin, k422UnprocessableEntity);
        CHECK(call("state", admin, k200OK)["state"] == "STOPPED");
        tx.exec(activateBot);

        constexpr auto longInterval = "UPDATE simulation_control SET interval_ms = 3600000";
        constexpr auto shortInterval = "UPDATE simulation_control SET interval_ms = 100";
        tx.exec(longInterval);
        CHECK(call("start", admin, k200OK)["state"] == "RUNNING");
        waitForOrder(stopped);
        CHECK(call("stop", admin, k200OK)["state"] == "STOPPED");

        const auto afterLongInterval = count();
        tx.exec(shortInterval);
        CHECK(call("start", admin, k200OK)["state"] == "RUNNING");
        waitForOrder(afterLongInterval);
        CHECK(call("stop", admin, k200OK)["state"] == "STOPPED");

        constexpr auto persisted = "SELECT state FROM simulation_control";
        CHECK(tx.exec(persisted).one_row()[0].as<std::string>() == "STOPPED");
    }

    void verifyAuthFlow(
        const drogon::HttpClientPtr& client,
        test::IdentitySchema& schema,
        const app::AuthConfig& authConfig
    ) {
        constexpr std::string_view traderRegistration =
            R"({"email":"trader@example.com","name":"Trader","password":"sample trader password"})";
        constexpr std::string_view adminRegistration =
            R"({"email":"admin@example.com","name":"Admin","password":"sample admin password"})";
        constexpr std::string_view traderLogin =
            R"({"email":"  TRADER@Example.com  ","password":"sample trader password"})";
        constexpr std::string_view adminLogin =
            R"({"email":"admin@example.com","password":"sample admin password"})";
        constexpr std::string_view invalidLogin =
            R"({"email":"unregistered@example.com","password":"wrong password"})";

        const auto registerUser = [&](std::string_view body) {
            const auto response =
                send(client, drogon::Post, "/api/v1/auth/register", {.body = body});
            REQUIRE(response->statusCode() == drogon::k201Created);
            REQUIRE(jsonBody(response)["id"].isString());
            return jsonBody(response)["id"].asString();
        };
        const auto traderId = registerUser(traderRegistration);
        const auto adminId = registerUser(adminRegistration);
        {
            pqxx::work tx(schema.admin);
            constexpr auto insertAdminRole =
                "INSERT INTO user_roles (user_id, role_id) "
                "SELECT $1::bigint, id FROM roles WHERE name = 'ADMIN'";
            tx.exec(insertAdminRole, pqxx::params{adminId});
            tx.commit();
        }

        verifyPreflight(client);

        const auto invalidDto = send(
            client,
            drogon::Post,
            loginPath,
            {.csrf = "1", .body = R"({"email":"trader@example.com"})"}
        );
        CHECK(invalidDto->statusCode() == drogon::k400BadRequest);
        CHECK(jsonBody(invalidDto)["code"].asString() == "INVALID_DTO");

        const auto missingRefresh = send(client, drogon::Post, refreshPath, {.csrf = "1"});
        CHECK(missingRefresh->statusCode() == drogon::k401Unauthorized);
        CHECK(jsonBody(missingRefresh)["code"].asString() == "INVALID_TOKEN");

        const auto anonymousLogout = send(client, drogon::Post, logoutPath, {.csrf = "1"});
        CHECK(anonymousLogout->statusCode() == drogon::k204NoContent);
        CHECK(anonymousLogout->getCookie(cookieName).maxAge() == 0);

        CHECK(
            send(
                client,
                drogon::Post,
                loginPath,
                {.origin = "https://untrusted.example", .csrf = "1", .body = traderLogin}
            )
                ->statusCode() == drogon::k403Forbidden
        );
        CHECK(
            send(client, drogon::Post, loginPath, {.origin = {}, .csrf = "1", .body = traderLogin})
                ->statusCode() == drogon::k403Forbidden
        );
        CHECK(
            send(client, drogon::Post, loginPath, {.body = traderLogin})->statusCode() ==
            drogon::k403Forbidden
        );

        const auto expectDenied = [&](std::string_view body) {
            const auto response =
                send(client, drogon::Post, loginPath, {.csrf = "1", .body = body});
            REQUIRE(response->statusCode() == drogon::k401Unauthorized);
            CHECK(jsonBody(response)["code"].asString() == "INVALID_CREDENTIALS");
            CHECK(response->getCookie(cookieName).value().empty());
        };
        expectDenied(R"({"email":"trader@example.com","password":"wrong password"})");
        {
            pqxx::nontransaction db(schema.admin);
            constexpr auto blockTrader =
                "UPDATE users SET status = 'BLOCKED' WHERE email = 'trader@example.com'";
            constexpr auto selectSessions = "SELECT id FROM user_sessions";
            constexpr auto activateTrader =
                "UPDATE users SET status = 'ACTIVE' WHERE email = 'trader@example.com'";
            db.exec(blockTrader);
            expectDenied(traderLogin);
            CHECK(db.exec(selectSessions).empty());
            db.exec(activateTrader);
        }
        const auto trader =
            issuedTokens(send(client, drogon::Post, loginPath, {.csrf = "1", .body = traderLogin}));
        const auto admin =
            issuedTokens(send(client, drogon::Post, loginPath, {.csrf = "1", .body = adminLogin}));

        verifyCatalog(client, schema, traderId, trader.access, admin.access);
        verifyStoredTokens(schema, trader);
        verifyAccounts(client, schema, trader, admin, traderId, adminId);
        verifyTransfers(client, schema, trader, admin);
        verifyAnalytics(client, schema, trader, admin);
        verifyOrders(client, schema, trader, admin, traderId, adminId);
        verifyOrderOpenFilter(client, schema, trader, admin, traderId, adminId);
        verifyMarketData(client, schema, trader, traderId);
        verifyCandles(client, schema, trader);
        verifyCancellation(client, schema, trader, admin);
        constexpr auto metricsPath = "/api/v1/metrics";
        CHECK(send(client, drogon::Get, metricsPath)->statusCode() == drogon::k401Unauthorized);
        CHECK(
            send(client, drogon::Get, metricsPath, {.access = trader.access})->statusCode() ==
            drogon::k403Forbidden
        );
        const auto report = send(client, drogon::Get, metricsPath, {.access = admin.access});
        REQUIRE(report->statusCode() == drogon::k200OK);
        const auto& metricsData = jsonBody(report);
        CHECK(metricsData["db_pool"]["capacity"].asUInt64() == 1);
        CHECK(metricsData["db_pool"]["busy"].asUInt64() == 0);
        CHECK(metricsData["db_pool"]["saturation"].asDouble() == 0.0);
        CHECK(metricsData["placement"]["total"]["success"].asUInt64() > 0);
        CHECK(metricsData["placement"]["total"]["rejected"].asUInt64() > 0);
        CHECK(metricsData["cancellation"]["total"]["rejected"].asUInt64() > 0);
        CHECK(metricsData["matching"]["p95_ms"].isNumeric());
        CHECK(metricsData["settlement"]["p99_ms"].isNumeric());
        CHECK(metricsData["market_queue"]["p50_ms"].isNumeric());
        CHECK(metricsData["http"]["total"]["rejected"].asUInt64() > 0);
        CHECK(report->body().find(admin.access) == std::string_view::npos);
        CHECK(report->body().find(report->getHeader("x-correlation-id")) == std::string_view::npos);
        verifySimulation(client, schema, trader, admin);
        verifyAccountBlock(client, schema, trader, admin, traderId, adminId);
        CHECK(
            send(client, drogon::Get, "/api/v1/test/role", {.access = trader.access})
                ->statusCode() == drogon::k403Forbidden
        );
        CHECK(
            send(client, drogon::Get, "/api/v1/test/role", {.access = admin.access})
                ->statusCode() == drogon::k204NoContent
        );

        // Граница в 256 байт проходит внутри многобайтного символа.
        const auto longAgent = std::string(255, 'a') + "Я";
        client->setUserAgent(longAgent);
        const auto longAgentLogin =
            send(client, drogon::Post, loginPath, {.csrf = "1", .body = traderLogin});
        CHECK(longAgentLogin->statusCode() == drogon::k200OK);
        {
            pqxx::nontransaction db(schema.admin);
            constexpr auto countOversized =
                "SELECT count(*) FROM user_sessions WHERE length(user_agent) > 256";
            constexpr auto countTruncated =
                "SELECT count(*) FROM user_sessions WHERE length(user_agent) = 256";
            const auto oversized = db.exec(countOversized).one_row()[0].as<std::size_t>();
            CHECK(oversized == 0);
            const auto truncated = db.exec(countTruncated).one_row()[0].as<std::size_t>();
            CHECK(truncated == 1);
        }
        CHECK(send(client, drogon::Get, mePath)->statusCode() == drogon::k401Unauthorized);
        const auto profile = send(client, drogon::Get, mePath, {.access = trader.access});
        REQUIRE(profile->statusCode() == drogon::k200OK);
        const auto& json = jsonBody(profile);
        CHECK(json["id"].isString());
        CHECK(json["id"].asString() == traderId);
        CHECK(json["email"].asString() == "trader@example.com");
        CHECK(json["name"].asString() == "Trader");
        REQUIRE(json["roles"].isArray());
        REQUIRE(json["roles"].size() == 1);
        CHECK(json["roles"][0].asString() == "TRADER");
        CHECK(json["permissions"].isUInt());
        CHECK(json["permissions"].asUInt() == 0);

        CHECK(
            send(client, drogon::Get, adminPath, {.access = trader.access})->statusCode() ==
            drogon::k403Forbidden
        );
        CHECK(
            send(client, drogon::Get, adminPath, {.access = admin.access})->statusCode() ==
            drogon::k204NoContent
        );
        CHECK(
            send(client, drogon::Get, ownerPath, {.access = trader.access, .userId = traderId})
                ->statusCode() == drogon::k204NoContent
        );
        CHECK(
            send(client, drogon::Get, ownerPath, {.access = trader.access, .userId = adminId})
                ->statusCode() == drogon::k403Forbidden
        );

        CHECK(
            send(client, drogon::Post, refreshPath, {.csrf = "0", .refresh = trader.refresh})
                ->statusCode() == drogon::k403Forbidden
        );
        {
            pqxx::nontransaction db(schema.admin);
            constexpr auto extendSession =
                "UPDATE user_sessions SET expires_at = now() + INTERVAL '1 hour' "
                "WHERE access_token_hash = $1";
            db.exec(extendSession, pqxx::params{identity::Token::hash(trader.access)});
        }
        const auto rotated = issuedTokens(
            send(client, drogon::Post, refreshPath, {.csrf = "1", .refresh = trader.refresh}),
            true
        );
        verifyStoredTokens(schema, rotated);
        const bool accessRotated = trader.access != rotated.access;
        const bool refreshRotated = trader.refresh != rotated.refresh;
        CHECK(accessRotated);
        CHECK(refreshRotated);
        CHECK(
            send(client, drogon::Get, mePath, {.access = trader.access})->statusCode() ==
            drogon::k401Unauthorized
        );
        CHECK(
            send(client, drogon::Post, refreshPath, {.csrf = "1", .refresh = trader.refresh})
                ->statusCode() == drogon::k401Unauthorized
        );

        CHECK(
            send(
                client,
                drogon::Post,
                logoutPath,
                {.origin = "https://untrusted.example", .csrf = "1", .refresh = rotated.refresh}
            )
                ->statusCode() == drogon::k403Forbidden
        );
        CHECK(
            send(client, drogon::Get, mePath, {.access = rotated.access})->statusCode() ==
            drogon::k200OK
        );
        const auto logout =
            send(client, drogon::Post, logoutPath, {.csrf = "1", .refresh = rotated.refresh});
        CHECK(logout->statusCode() == drogon::k204NoContent);
        CHECK(logout->getCookie(cookieName).maxAge() == 0);
        CHECK(
            send(client, drogon::Get, mePath, {.access = rotated.access})->statusCode() ==
            drogon::k401Unauthorized
        );
        CHECK(
            send(client, drogon::Post, refreshPath, {.csrf = "1", .refresh = rotated.refresh})
                ->statusCode() == drogon::k401Unauthorized
        );

        const auto secondSession = issuedTokens(longAgentLogin);
        CHECK(
            send(client, drogon::Get, mePath, {.access = secondSession.access})->statusCode() ==
            drogon::k200OK
        );

        const auto wrongCredentials = [&] {
            return send(client, drogon::Post, loginPath, {.csrf = "1", .body = invalidLogin});
        };
        for (std::size_t attempt = 0; attempt < authConfig.login_email_limit; ++attempt) {
            expectDenied(invalidLogin);
        }
        const auto throttled = wrongCredentials();
        CHECK(throttled->statusCode() == drogon::k429TooManyRequests);
        CHECK_FALSE(throttled->getHeader("retry-after").empty());
        CHECK(throttled->getHeader("access-control-expose-headers").contains("Retry-After"));
    }
}

TEST_CASE(
    "HTTP authentication creates, guards, rotates and revokes sessions",
    "[integration][postgres]"
) {
    const auto config = test::databaseConfig();
    test::IdentitySchema schema(config, true);
    database::Database db(schema.config, 1);
    db.connect();

    database::IdentityRepository registrationRepository(db);
    database::SessionRepository sessionRepository(db);
    database::CatalogRepository catalogRepository;
    oms::MarketQueue marketQueue(16, std::chrono::seconds(5));
    {
        pqxx::work tx(schema.admin);
        constexpr auto interrupted =
            "UPDATE simulation_control SET state = 'RUNNING', interval_ms = 100";
        tx.exec(interrupted);
        tx.commit();
    }
    simulation::Controller controller(db, marketQueue);
    controller.initialize();
    catalog::CatalogService catalogService(db, catalogRepository, marketQueue);
    const app::AuthConfig authConfig;
    auto hasher = std::make_shared<identity::PasswordHasher>(authConfig.password_max_in_flight);
    identity::RegistrationService registration(registrationRepository, hasher);
    identity::SessionService sessions(
        sessionRepository,
        authConfig.access_ttl,
        authConfig.refresh_ttl
    );
    identity::AuthenticationService
        authentication(registrationRepository, sessions, *hasher, authConfig);

    app::ServerConfig serverConfig;
    serverConfig.cors_origin = allowedOrigin;
    server::http::configure(serverConfig);
    server::registerIdentityRoute(registration);
    server::registerAuthenticationRoutes(
        authentication,
        sessions,
        serverConfig,
        authConfig.secure_cookie
    );
    server::registerAccountRoute(db, sessions, marketQueue);
    server::registerTransferRoutes(db, sessions);
    server::registerOrderRoutes(db, marketQueue, sessions);
    server::registerSimulationRoutes(controller, sessions);
    registerTestRoutes(sessions);
    server::registerCatalogRoutes(catalogService, sessions);
    server::registerAnalyticsRoutes(db, sessions);
    server::registerMarketDataRoutes(db, sessions);
    server::registerMetricsRoute(sessions);

    std::jthread worker;
    std::exception_ptr error;
    auto& httpApp = drogon::app();
    httpApp.addListener("127.0.0.1", 0).setThreadNum(1).registerBeginningAdvice([&] {
        const auto port = httpApp.getListeners().at(0).toPort();
        httpApp.getLoop()->queueInLoop([&, port] {
            worker = std::jthread([&, port] {
                try {
                    trantor::EventLoopThread clientLoop;
                    clientLoop.run();
                    const auto client = drogon::HttpClient::newHttpClient(
                        "http://127.0.0.1:" + std::to_string(port),
                        clientLoop.getLoop()
                    );
                    verifyAuthFlow(client, schema, authConfig);
                }
                catch (...) {
                    error = std::current_exception();
                }
                httpApp.quit();
            });
        });
    });
    httpApp.run();
    worker.join();
    if (error) {
        std::rethrow_exception(error);
    }
}
