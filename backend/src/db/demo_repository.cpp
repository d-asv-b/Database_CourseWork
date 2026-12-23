#include "demo_repository.hpp"

#include "db/database.hpp"
#include "db/domain_sql.hpp"

namespace exchange::database {
    DemoRepository::DemoRepository(Database& db) : _db(db) {}

    void DemoRepository::echo(std::int64_t id, types::Decimal amount, EchoCompletion done) {
        _db.query(
            [id, amount = std::move(amount)](Transaction& tx) {
                const auto row = tx.exec(
                    "SELECT $1::bigint, $2::numeric(40, 20), CURRENT_TIMESTAMP",
                    pqxx::params{id, amount}
                ).one_row();

                return EchoResult{
                    row[0].as<std::int64_t>(),
                    row[1].as<types::Decimal>(),
                    row[2].as<types::Timestamp>()
                };
            },
            std::move(done)
        );
    }
}
