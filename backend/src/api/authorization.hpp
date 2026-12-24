#pragma once

#include "api/http.hpp"
#include "identity/auth.hpp"
#include "identity/session_service.hpp"

#include <functional>
#include <string>

#include <drogon/HttpRequest.h>
#include <drogon/HttpResponse.h>

namespace exchange::server {
    void registerMetricsRoute(identity::SessionService& sessions);

    // Для проверки владельца передаём в auth.isOwner идентификатор владельца ресурса из БД.
    // Для асинхронной работы обработчик копирует нужные поля контекста.
    using ProtectedHandler = std::function<
        void(const drogon::HttpRequestPtr&, const identity::AuthContext&, http::Callback&&)>;

    drogon::HttpResponsePtr
    authError(const drogon::HttpRequestPtr& request, const identity::AuthFailure& failure);

    http::Handler
    requireAuthentication(identity::SessionService& sessions, ProtectedHandler handler);

    http::Handler requirePermission(
        identity::SessionService& sessions,
        identity::Permission permission,
        ProtectedHandler handler
    );

    http::Handler
    requireRole(identity::SessionService& sessions, std::string role, ProtectedHandler handler);
}
