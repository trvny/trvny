#include <algorithm>
#include <cstdio>
#include <iostream>
#include <map>
#include <string>
#include <utility>
#include <vector>

std::string trim(const std::string &s)
{
    const auto first = s.find_first_not_of(" \t\r");
    if (first == std::string::npos)
        return "";
    return s.substr(first, s.find_last_not_of(" \t\r") - first + 1);
}

bool is_number(const std::string &s)
{
    return !s.empty() && s.find_first_not_of("0123456789") == std::string::npos;
}

int main()
{
    std::map<std::string, unsigned long long> totals;
    int skipped = 0;
    std::string line;

    while (std::getline(std::cin, line)) {
        if (trim(line).empty())
            continue;

        std::vector<std::string> fields;
        std::size_t start = 0, comma;
        while ((comma = line.find(',', start)) != std::string::npos) {
            fields.push_back(trim(line.substr(start, comma - start)));
            start = comma + 1;
        }
        fields.push_back(trim(line.substr(start)));

        if (fields.size() != 4 || fields[0].empty() || fields[1].empty() ||
            !is_number(fields[2]) || !is_number(fields[3]) || std::stoull(fields[2]) == 0) {
            ++skipped;
            continue;
        }
        totals[fields[0]] += std::stoull(fields[2]) * std::stoull(fields[3]);
    }

    std::vector<std::pair<std::string, unsigned long long>> rows(totals.begin(), totals.end());
    std::stable_sort(rows.begin(), rows.end(),
                     [](const auto &a, const auto &b) { return a.second > b.second; });

    for (const auto &[name, cents] : rows)
        std::printf("%s %llu.%02llu\n", name.c_str(), cents / 100, cents % 100);
    std::printf("skipped: %d\n", skipped);
}
