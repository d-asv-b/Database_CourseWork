#include "domain/decimal.hpp"
#include "domain/enums.hpp"
#include "domain/id.hpp"
#include "domain/value.hpp"
#include "matching/order_book.hpp"

#include <chrono>
#include <iostream>
#include <stdexcept>
#include <variant>

namespace {
    using namespace exchange::matching;
    using namespace exchange::types;

    double runPairs(int count) {
        OrderBook book;
        const Price price{Decimal{100}};
        const Quantity quantity{Decimal{1}};
        const auto start = std::chrono::steady_clock::now();
        for (int i = 1; i <= count; ++i) {
            LimitOrder maker{OrderId{2 * i}, UserId{1}, OrderSide::Sell, price, quantity, {}};
            LimitOrder taker{OrderId{2 * i + 1}, UserId{2}, OrderSide::Buy, price, quantity, {}};
            book.add(maker);
            const auto plan = book.planLimit(taker);
            book.applyCommitted(taker, std::get<Fill>(plan));
        }

        const auto elapsed = std::chrono::steady_clock::now() - start;
        if (book.best(OrderSide::Sell)) {
            throw std::logic_error("Unexpected maker remainder");
        }
        return std::chrono::duration<double>(elapsed).count();
    }
}

int main() {
    runPairs(10000);
    std::cout << "pairs,seconds\n";
    for (int i = 0; i < 5; ++i) {
        std::cout << "100000," << runPairs(100000) << '\n';
    }
}
