#include <iostream>
int main() {
    long long n, x, sum = 0;
    if (!(std::cin >> n)) return 0;
    for (long long i = 0; i < n; ++i) { std::cin >> x; sum += x; }
    std::cout << sum << '\n';
}
