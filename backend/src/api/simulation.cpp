#include "simulation.hpp"

#include "api/authorization.hpp"
#include "api/http.hpp"
#include "simulation/controller.hpp"

#include <string>
#include <utility>

namespace exchange::server {
    namespace {
        using namespace drogon;
        using namespace simulation;

        HttpResponsePtr renderState(State state) {
            Json::Value body;
            body["state"] = stateName(state);
            return http::json_response(body, k200OK);
        }

        HttpResponsePtr failure(const HttpRequestPtr& request, Error error) {
            switch (error) {
                case Error::Conflict:
                    return http::error(
                        request,
                        k409Conflict,
                        "INVALID_SIMULATION_STATE",
                        "Invalid simulation transition."
                    );
                case Error::Configuration:
                    return http::error(
                        request,
                        k422UnprocessableEntity,
                        "INVALID_SIMULATION_CONFIG",
                        "Check simulation settings."
                    );
                case Error::Busy:
                    return http::error(
                        request,
                        k503ServiceUnavailable,
                        "SIMULATION_BUSY",
                        "Simulation queue is full."
                    );
                default:
                    return http::error(
                        request,
                        k503ServiceUnavailable,
                        "SIMULATION_UNAVAILABLE",
                        "Simulation unavailable."
                    );
            }
        }
    }

    void registerSimulationRoutes(Controller& controller, identity::SessionService& sessions) {
        const auto route = [&](const std::string& path, Command command) {
            const auto method = command == Command::State ? Get : Post;
            http::register_route(
                "/api/v1/simulation/" + path,
                method,
                requirePermission(
                    sessions,
                    identity::Permission::ManageSimulation,
                    [&controller, command](
                        const HttpRequestPtr& request,
                        const identity::AuthContext&,
                        http::Callback&& callback
                    ) {
                        http::dispatch(
                            request,
                            std::move(callback),
                            [&controller, command](auto done) {
                                controller.submit(command, std::move(done));
                            },
                            renderState,
                            failure
                        );
                    }
                )
            );
        };
        route("start", Command::Start);
        route("pause", Command::Pause);
        route("resume", Command::Resume);
        route("stop", Command::Stop);
        route("state", Command::State);
    }
}
