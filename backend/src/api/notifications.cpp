#include "notifications.hpp"

#include "db/connection.hpp"

#include <charconv>
#include <chrono>
#include <cstdint>
#include <exception>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <system_error>
#include <unordered_map>
#include <utility>
#include <vector>

#include <drogon/WebSocketController.h>
#include <drogon/utils/Utilities.h>
#include <spdlog/spdlog.h>

namespace exchange::server {
    namespace {
        using namespace std::chrono_literals;
        using Clock = std::chrono::steady_clock;
        using Socket = drogon::WebSocketConnectionPtr;

        constexpr auto maxConnections = 128;
        constexpr auto ackTimeout = 15s;

        std::int64_t parseId(std::string_view value) {
            std::int64_t id{};
            const auto [end, error] =
                std::from_chars(value.data(), value.data() + value.size(), id);
            return error == std::errc{} && end == value.data() + value.size() && id > 0 ? id : 0;
        }

        struct Subscription {
                Clock::time_point deadline = Clock::now() + ackTimeout;
                std::int64_t market{};
                std::int64_t owner{};
                std::string token;
                bool checking{};
                bool failed{};
                bool ready{};
                std::string ack;
                bool marketDirty{};
                bool privateDirty{};
                bool privateReady{};
        };

        class Notifications final : public drogon::WebSocketController<Notifications, false>,
                                    public std::enable_shared_from_this<Notifications> {
            public:
                WS_PATH_LIST_BEGIN
                WS_PATH_ADD("/api/v1/events");
                WS_PATH_LIST_END

                Notifications(std::string origin, identity::SessionService& sessions)
                    : _origin(std::move(origin)), _sessions(sessions) {}

                void handleNewConnection(
                    const drogon::HttpRequestPtr& request,
                    const Socket& socket
                ) override {
                    const auto& origin = request->getHeader("origin");
                    const bool allowed = origin.empty() || origin == _origin;

                    if (allowed) {
                        std::scoped_lock lock(_mutex);
                        if (_clients.size() < maxConnections) {
                            _clients.try_emplace(socket);
                            return;
                        }
                    }
                    socket->forceClose();
                }

                void handleConnectionClosed(const Socket& socket) override {
                    std::scoped_lock lock(_mutex);
                    _clients.erase(socket);
                }

                void handleNewMessage(
                    const Socket& socket,
                    std::string&& message,
                    const drogon::WebSocketMessageType& type
                ) override {
                    if (type == drogon::WebSocketMessageType::Ping ||
                        type == drogon::WebSocketMessageType::Pong) {
                        return;
                    }

                    std::string token;
                    {
                        std::scoped_lock lock(_mutex);
                        const auto entry = _clients.find(socket);
                        if (entry == _clients.end()) {
                            return;
                        }
                        auto& client = entry->second;
                        if (type != drogon::WebSocketMessageType::Text) {
                            client.failed = true;
                        }
                        else if (client.market == 0) {
                            const auto space = message.find(' ');
                            client.market = parseId(std::string_view(message).substr(0, space));
                            if (client.market == 0) {
                                client.failed = true;
                                return;
                            }
                            if (space == std::string::npos) {
                                client.ready = true;
                            }
                            else {
                                client.token = message.substr(space + 1);
                                token = client.token;
                                client.failed = token.empty();
                                client.checking = !client.failed;
                            }
                        }
                        else if (!client.ack.empty() && message == client.ack) {
                            client.ack.clear();
                        }
                        else {
                            client.failed = true;
                        }
                    }
                    if (!token.empty()) {
                        authenticate(socket, token, true);
                    }
                }

                void changed(std::string_view payload, bool isPrivate) {
                    const auto id = parseId(payload);
                    if (id == 0) {
                        return;
                    }
                    std::scoped_lock lock(_mutex);
                    for (auto& [socket, client] : _clients) {
                        if (isPrivate && client.owner == id) {
                            client.privateDirty = true;
                        }
                        if (!isPrivate && client.market == id) {
                            client.marketDirty = true;
                        }
                    }
                }

                void refreshAll() {
                    std::scoped_lock lock(_mutex);
                    for (auto& [socket, client] : _clients) {
                        client.marketDirty = true;
                        client.privateDirty = client.owner != 0;
                    }
                }

                void flush() {
                    std::vector<Socket> closing;
                    std::vector<std::pair<Socket, std::string>> checks;
                    std::vector<std::pair<Socket, std::string>> messages;
                    const auto now = Clock::now();
                    {
                        std::scoped_lock lock(_mutex);
                        for (auto& [socket, client] : _clients) {
                            const bool waiting =
                                client.market == 0 || client.checking || !client.ack.empty();
                            if (client.failed || (waiting && now >= client.deadline)) {
                                client.failed = true;
                                closing.push_back(socket);
                                continue;
                            }
                            if (waiting) {
                                continue;
                            }
                            if (client.ready) {
                                enqueue(messages, socket, client, now, "ready");
                                client.ready = false;
                            }
                            else if (client.privateReady) {
                                enqueue(
                                    messages,
                                    socket,
                                    client,
                                    now,
                                    client.marketDirty ? "both" : "private"
                                );
                                client.privateReady = false;
                                client.marketDirty = false;
                            }
                            else if (client.privateDirty) {
                                client.checking = true;
                                client.privateDirty = false;
                                client.deadline = now + ackTimeout;
                                checks.emplace_back(socket, client.token);
                            }
                            else if (client.marketDirty) {
                                enqueue(messages, socket, client, now, "market");
                                client.marketDirty = false;
                            }
                        }
                    }

                    for (const auto& socket : closing) {
                        socket->forceClose();
                    }
                    for (const auto& [socket, token] : checks) {
                        authenticate(socket, token, false);
                    }
                    for (const auto& [socket, message] : messages) {
                        socket->send(message);
                    }
                }

            private:
                static void enqueue(
                    std::vector<std::pair<Socket, std::string>>& messages,
                    const Socket& socket,
                    Subscription& client,
                    Clock::time_point now,
                    std::string_view message
                ) {
                    // До ACK у клиента только один кадр и флаги последующих изменений.
                    client.ack = drogon::utils::genRandomString(24);
                    messages.emplace_back(socket, std::string(message) + " " + client.ack);
                    client.deadline = now + ackTimeout;
                }

                void authenticate(const Socket& socket, std::string_view token, bool first) {
                    _sessions.authenticate(
                        token,
                        [weak = weak_from_this(), socket, first](auto auth) {
                            if (const auto self = weak.lock()) {
                                self->authenticated(socket, auth, first);
                            }
                        }
                    );
                }

                void authenticated(
                    const Socket& socket,
                    const identity::AuthResult<identity::AuthContext>& auth,
                    bool first
                ) {
                    std::scoped_lock lock(_mutex);
                    const auto entry = _clients.find(socket);
                    if (entry == _clients.end()) {
                        return;
                    }
                    auto& client = entry->second;
                    client.checking = false;
                    if (!auth) {
                        client.failed = true;
                        return;
                    }
                    if (first) {
                        client.owner = auth->userId.value();
                        client.ready = true;
                    }
                    else if (client.owner == auth->userId.value()) {
                        client.privateReady = true;
                    }
                    else {
                        client.failed = true;
                    }
                }

                std::string _origin;
                identity::SessionService& _sessions;
                std::mutex _mutex;
                std::unordered_map<Socket, Subscription> _clients;
        };

        void listen(
            const app::DatabaseConfig& config,
            Notifications& controller,
            std::stop_token stop
        ) {
            while (!stop.stop_requested()) {
                try {
                    auto connection = database::openConnection(config);
                    connection->listen("exchange_market", [&](pqxx::notification note) {
                        controller.changed(note.payload, false);
                    });
                    connection->listen("exchange_user", [&](pqxx::notification note) {
                        controller.changed(note.payload, true);
                    });
                    controller.refreshAll();
                    while (!stop.stop_requested()) {
                        connection->await_notification(0, 250000);
                    }
                }
                catch (const std::exception&) {
                    spdlog::warn("WebSocket notification listener disconnected");
                    for (int i = 0; i < 10 && !stop.stop_requested(); ++i) {
                        std::this_thread::sleep_for(100ms);
                    }
                }
            }
        }
    }

    std::jthread registerNotifications(
        const app::Config& config,
        identity::SessionService& sessions
    ) {
        auto controller = std::make_shared<Notifications>(config.server.cors_origin, sessions);
        auto& http = drogon::app();
        http.setClientMaxWebSocketMessageSize(256);
        http.registerController(controller);

        http.getLoop()->runEvery(0.25, [weak = std::weak_ptr(controller)] {
            if (const auto live = weak.lock()) {
                live->flush();
            }
        });
        return std::jthread([db = config.database, controller](std::stop_token stop) {
            listen(db, *controller, stop);
        });
    }
}
