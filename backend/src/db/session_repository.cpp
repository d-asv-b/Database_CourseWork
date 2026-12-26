#include "session_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <utility>

namespace exchange::database {
    SessionRepository::SessionRepository(Database& db) : _db(db) {}

    void SessionRepository::create(
        types::UserId userId,
        identity::ClientInfo client,
        std::string accessHash,
        std::string refreshHash,
        std::chrono::seconds accessTtl,
        std::chrono::seconds refreshTtl,
        Completion<SessionLifetime> done
    ) {
        _db.query(
            [userId,
             client = std::move(client),
             accessHash = std::move(accessHash),
             refreshHash = std::move(refreshHash),
             accessTtl,
             refreshTtl](Transaction& tx) -> SessionLifetime {
                const auto inserted = tx.exec(
                    R"sql(
                    WITH active_user AS MATERIALIZED (
                        SELECT id FROM users WHERE id = $1 AND status = 'ACTIVE' FOR SHARE
                    ), timing AS MATERIALIZED (
                        SELECT id, clock_timestamp() AS issued_at FROM active_user
                    )
                    INSERT INTO user_sessions (
                        user_id, created_at, access_token_hash, refresh_token_hash,
                        access_expires_at, expires_at, last_used_at, ip, user_agent
                    )
                    SELECT id, issued_at, $2, $3,
                        issued_at + LEAST($4::bigint, $5::bigint) * INTERVAL '1 second',
                        issued_at + $5::bigint * INTERVAL '1 second', issued_at, $6::inet, $7
                    FROM timing
                    WHERE $4::bigint > 0 AND $5::bigint > 0
                    RETURNING EXTRACT(EPOCH FROM access_expires_at - created_at)::bigint,
                              EXTRACT(EPOCH FROM expires_at - created_at)::bigint
                    )sql",
                    pqxx::params{
                        userId,
                        accessHash,
                        refreshHash,
                        accessTtl.count(),
                        refreshTtl.count(),
                        client.ip,
                        client.userAgent
                    }
                );
                if (inserted.empty()) {
                    return {};
                }
                const auto row = inserted.one_row();
                return {row[0].as<std::int64_t>(), row[1].as<std::int64_t>()};
            },
            std::move(done)
        );
    }

    void SessionRepository::rotate(
        std::string oldRefreshHash,
        std::string accessHash,
        std::string refreshHash,
        std::chrono::seconds accessTtl,
        Completion<SessionLifetime> done
    ) {
        _db.query(
            [oldRefreshHash = std::move(oldRefreshHash),
             accessHash = std::move(accessHash),
             refreshHash = std::move(refreshHash),
             accessTtl](Transaction& tx) -> SessionLifetime {
                // После ожидания блокировки PostgreSQL повторно проверяет старый хеш.
                const auto updated = tx.exec(
                    R"sql(
                    WITH candidate AS MATERIALIZED (
                        SELECT s.id, s.expires_at
                        FROM user_sessions s JOIN users u ON u.id = s.user_id
                        WHERE s.refresh_token_hash = $1 AND s.revoked_at IS NULL
                          AND s.expires_at > statement_timestamp() AND u.status = 'ACTIVE'
                        FOR UPDATE OF s FOR SHARE OF u
                    ), timing AS MATERIALIZED (
                        SELECT id, expires_at, clock_timestamp() AS used_at FROM candidate
                    )
                    UPDATE user_sessions s
                    SET access_token_hash = $2, refresh_token_hash = $3,
                        access_expires_at = LEAST(
                            timing.used_at + $4::bigint * INTERVAL '1 second', timing.expires_at
                        ),
                        last_used_at = timing.used_at
                    FROM timing
                    WHERE s.id = timing.id AND s.refresh_token_hash = $1
                      AND $4::bigint > 0
                      AND timing.expires_at >= timing.used_at + INTERVAL '1 second'
                    RETURNING FLOOR(EXTRACT(EPOCH FROM s.access_expires_at - timing.used_at))::bigint,
                              FLOOR(EXTRACT(EPOCH FROM timing.expires_at - timing.used_at))::bigint
                    )sql",
                    pqxx::params{oldRefreshHash, accessHash, refreshHash, accessTtl.count()}
                );
                if (updated.empty()) {
                    return {};
                }
                const auto row = updated.one_row();
                return {row[0].as<std::int64_t>(), row[1].as<std::int64_t>()};
            },
            std::move(done)
        );
    }

    void SessionRepository::authenticate(
        std::string accessHash,
        Completion<std::optional<identity::AuthContext>> done
    ) {
        _db.queryReadOnly(
            [accessHash =
                 std::move(accessHash)](Transaction& tx) -> std::optional<identity::AuthContext> {
                const auto found = tx.exec(
                    R"sql(
                    SELECT u.id, s.id, u.email, u.name, r.name, r.permission_code
                    FROM user_sessions s JOIN users u ON u.id = s.user_id
                    LEFT JOIN user_roles ur ON ur.user_id = u.id
                    LEFT JOIN roles r ON r.id = ur.role_id
                    WHERE s.access_token_hash = $1 AND s.revoked_at IS NULL AND u.status = 'ACTIVE'
                      AND s.access_expires_at > statement_timestamp()
                      AND s.expires_at > statement_timestamp()
                    ORDER BY r.name
                    )sql",
                    pqxx::params{accessHash}
                );
                if (found.empty()) {
                    return std::nullopt;
                }

                const auto first = found.front();
                identity::AuthContext context{
                    first[0].as<types::UserId>(),
                    first[1].as<types::SessionId>(),
                    first[2].as<std::string>(),
                    first[3].as<std::string>(),
                    {},
                    0
                };
                for (const auto& row : found) {
                    if (!row[4].is_null()) {
                        context.roles.push_back(row[4].as<std::string>());
                        context.permissions |=
                            static_cast<std::uint32_t>(row[5].as<std::int32_t>());
                    }
                }
                return context;
            },
            std::move(done)
        );
    }

    void SessionRepository::revoke(std::string refreshHash, Completion<bool> done) {
        _db.query(
            [refreshHash = std::move(refreshHash)](Transaction& tx) {
                const auto updated = tx.exec(
                    // Фиксируем id по снимку на начало запроса. Если refresh успеет
                    // сменить хеш во время ожидания строки, отзываем ту же сессию.
                    R"sql(
                    UPDATE user_sessions
                    SET revoked_at = clock_timestamp()
                    WHERE id = (
                        SELECT id FROM user_sessions WHERE refresh_token_hash = $1
                    ) AND revoked_at IS NULL
                    RETURNING id
                    )sql",
                    pqxx::params{refreshHash}
                );
                return !updated.empty();
            },
            std::move(done)
        );
    }
}
