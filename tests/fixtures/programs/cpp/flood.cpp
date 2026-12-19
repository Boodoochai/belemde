#include <iostream>
#include <string>
int main() {
    const std::string chunk(4096, 'x');
    for (int i = 0; i < 2048; ++i) {
        std::cout << chunk << std::flush;
        std::cerr << chunk << std::flush;
    }
}
