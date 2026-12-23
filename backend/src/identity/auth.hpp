#pragma once

#include "domain/id.hpp"

#include <algorithm>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace exchange::identity {
    enum class Permission : std::uint32_t {
        ManageMarkets = 1,
        ManageAssets = 2,
        ReadAnyAccount = 4,
        ManageSimulation = 8,
    };

    struct AuthContext {
            types::UserId userId;
            types::SessionId sessionId;
            std::string email;
            std::string name;
            std::vector<std::string> roles;
            std::uint32_t permissions{};

            [[nodiscard]]
            bool hasPermission(Permission permission) const noexcept {
                return (permissions & static_cast<std::uint32_t>(permission)) != 0;
            }

            [[nodiscard]]
            bool hasRole(std::string_view role) const noexcept {
                return std::ranges::find(roles, role) != roles.end();
            }

            [[nodiscard]]
            bool isOwner(types::UserId owner) const noexcept {
                return userId == owner;
            }
    };

    struct ClientInfo {
            std::string ip;
            std::string userAgent;
    };
}
