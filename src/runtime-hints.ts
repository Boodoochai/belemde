const explanations: readonly [RegExp, string][] = [
  [/signed integer overflow/i, "Переполнение знакового целого. Расширьте операнды до вычисления и сверьте границы суммы или произведения."],
  [/shift exponent|shift base/i, "Некорректный битовый сдвиг. Проверьте диапазон количества битов и тип левого операнда."],
  [/division by zero|ZeroDivisionError/i, "Деление на ноль. Проверьте делитель и модуль на граничных входах."],
  [/AddressSanitizer: (?:heap|stack|global)-buffer-overflow|index .{0,64} out of bounds|attempt to subscript container|IndexError:/i,
    "Выход за границы. Проверьте размер контейнера, пустые случаи и переход между индексацией с 0 и с 1."],
  [/heap-use-after-free|stack-use-after-(?:scope|return)/i, "Обращение к объекту после окончания его жизни. Проверьте ссылки, указатели и итераторы после удаления или перераспределения."],
  [/RecursionError|AddressSanitizer: stack-overflow/i, "Переполнен стек. Проверьте базовый случай. Для глубокого обхода можно использовать явный стек."],
  [/MemoryError:|std::bad_alloc/i, "Не удалось выделить память. Проверьте размеры массивов и таблиц и оцените пиковое потребление."],
  [/EOFError:|ValueError: (?:not enough|too many) values to unpack|invalid literal for int\(\)/i,
    "Разбор ввода не совпал с форматом. Сверьте число наборов, поля каждой строки и чтение до конца файла."],
];

export function runtimeHint(stderr: string): string | undefined {
  const bounded = stderr.length > 65536 ? stderr.slice(0, 32768) + "\n" + stderr.slice(-32768) : stderr;
  return explanations.find(([pattern]) => pattern.test(bounded))?.[1];
}
