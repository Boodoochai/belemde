# belemde

Настольная среда для спортивного программирования под Windows x64. В ней можно
писать на C++ и Python, запускать тесты и стресс-тесты, сохранять контрпримеры
и отправлять решения на Codeforces и AtCoder через браузерное расширение.

Приложение использует Rust и Tauri 2. Интерфейс написан на TypeScript,
редактор построен на CodeMirror 6. [Архитектура](docs/ARCHITECTURE.md)

[Скачать готовый выпуск для Windows](https://github.com/Boodoochai/belemde-releases/releases/latest) ·
[Руководство](docs/INSTALL.md) · [Тесты и стресс-тесты](docs/WORKBENCH.md)

## Интерфейс

![Слева открыт редактор C++, справа видны пять пройденных тестов и вывод программы](docs/screenshots/editor-tests.png)

*Редактор C++ и результаты пяти тестов.*

![В редакторе выделена точка останова, справа показаны значения переменных и выражений](docs/screenshots/debugger.png)

*Отладчик на точке останова с переменными и наблюдениями.*

## Сборка под Windows x64

Понадобятся Node.js 24, Python 3, Rust 1.90 с целью `x86_64-pc-windows-msvc`,
компилятор MSVC, Windows SDK и WebView2 Runtime. Выполните в PowerShell
из корня репозитория.

```powershell
npm ci
python -B scripts/prepare_languages.py
npm run tauri build -- --no-bundle
```

Скрипт подготовки загружает закреплённые версии clangd, Node.js для Pyright,
форматтеров и отладчика и проверяет контрольные суммы. Он сохраняет инструменты
внутри проекта. Готовый EXE появится в `src-tauri/target/release/`.
Чтобы запустить этот EXE с браузерным расширением и языковыми инструментами,
скопируйте их рядом с ним:

```powershell
Copy-Item -Recurse -Force browser-extension, language-tools src-tauri/target/release/
```

Для запуска решений укажите Python и компилятор C++ в настройках IDE.

Сборка из исходников использует отдельный профиль SportIDE Source.
Подписанные автообновления доступны в официальном выпуске.

## Проверки

```sh
npm ci
npm run build
node --test --test-force-exit tests/*.test.mjs
```

Ядро можно собрать на Linux без GUI.

```sh
cargo build --manifest-path src-tauri/Cargo.toml --locked --no-default-features --lib
```

Уведомления и условия для зависимостей приведены в
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
