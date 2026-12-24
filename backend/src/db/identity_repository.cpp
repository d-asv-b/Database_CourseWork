#include "identity_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

#include <optional>
#include <utility>

namespace exchange::database {
    IdentityRepository::IdentityRepository(Database& db) : _db(db) {}

    void IdentityRepository::findCredentials(std::string email, CredentialsCompletion done) {
        _db.query(
            [email = std::move(email)](Transaction& tx) -> std::optional<Credentials> {
                const auto found = tx.exec(
                    "SELECT id, pwd_hash, status = 'ACTIVE' FROM users WHERE email = $1",
                    pqxx::params{email}
                );
                if (found.empty()) {
                    return std::nullopt;
                }

                const auto row = found.one_row();
                return Credentials{
                    row[0].as<types::UserId>(),
                    row[1].as<std::string>(),
                    row[2].as<bool>()
                };
            },
            std::move(done)
        );
    }

    void IdentityRepository::createTrader(
        std::string email,
        std::string name,
        std::string passwordHash,
        RegistrationCompletion done
    ) {
        _db.query(
            [
                email = std::move(email),
                name = std::move(name),
                hash = std::move(passwordHash)
            ](Transaction& tx) -> std::optional<types::UserId> {
                const auto inserted = tx.exec(
                    "INSERT INTO users (email, name, pwd_hash) VALUES ($1, $2, $3) "
                    "ON CONFLICT ON CONSTRAINT uq_users_email DO NOTHING RETURNING id",
                    pqxx::params{email, name, hash}
                );
                if (inserted.empty()) {
                    return std::nullopt;
                }

                const auto id = inserted.one_row()[0].as<types::UserId>();
                // Если роли нет, one_row завершится ошибкой и INSERT пользователя откатится.
                tx.exec(
                      "INSERT INTO user_roles (user_id, role_id) "
                      "SELECT $1, id FROM roles WHERE name = 'TRADER' RETURNING role_id",
                      pqxx::params{id}
                )
                    .one_row();
                return id;
            },
            [done = std::move(done)](std::expected<std::optional<types::UserId>, Status> result) {
                if (!result) {
                    done(std::unexpected(result.error()));
                }
                else if (!*result) {
                    done(std::unexpected(Status::Conflict));
                }
                else {
                    done(**result);
                }
            }
        );
    }
}
