#pragma once

#include "simulation/generator.hpp"

namespace exchange::database {
    class Transaction;
    namespace simulation_repository {
        bool restorePaused(Transaction& tx);
        bool save(Transaction& tx, const char* state);
        simulation::Config load(Transaction& tx);
    }
}
