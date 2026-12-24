#pragma once

#include <string>

namespace exchange::identity {
    // Проверяет синтаксис почтового адреса и приводит его к каноническому ASCII.
    bool normalizeEmail(std::string& email);
}
