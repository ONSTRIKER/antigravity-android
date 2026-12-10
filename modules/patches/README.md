# Antigravity Core Binary Patcher (`modules/patches`)

Модуль точечного бинарного патчинга ядра Antigravity (`language_server`) под архитектуры **Android ARM64 (`aarch64`)** и **Intel `x86_64`**. Обеспечивает обход платформенных ограничений (Android seccomp, Bionic libc, отсутствие LSE atomics на ARMv8.0-A) и интеграцию с runtime-окружением.

---

## 1. Архитектура

```
modules/patches/
├── pipeline.py              # CLI-оркестратор и API запуска пайплайна
├── spec/
│   └── patch_manifest.json  # Спецификация ожидаемых патчей и политик
├── engine/                  # Низкоуровневые движки анализа и модификации
│   ├── elf_scanner.py       # Парсер ELF64/AArch64 и локатор секции .text
│   ├── pclntab_scanner.py   # Парсер таблицы функций Go pclntab и MOVZ-кодировщик
│   ├── byte_replacer.py     # Поиск и in-place замена байтовых паттернов
│   ├── reporter.py          # Формирование JSON-отчетов по выполненным патчам
│   └── patch_context.py     # Модель контекста выполнения
├── groups/                  # Функциональные группы патчей
│   ├── gates/               # Обход CLI gate и Enterprise Auth
│   ├── syscalls/            # Замена seccomp-блокируемых faccessat2/fchmodat2
│   ├── sigill/              # Защита обработчика SIGILL (для liblse_compat)
│   ├── sigsys/              # Защита обработчика SIGSYS (x86_64 libseccomp_compat)
│   ├── resolv/              # Редирект /etc/resolv.conf и /etc/hosts на относительные пути etc//...
│   └── failfast/            # Подавление проверок CPU ARMv8.0-A и preinit atomic
└── tests/                   # Модульные и интеграционные тесты
    ├── test_byte_replacer.py
    ├── test_elf_scanner.py
    ├── test_pclntab_scanner.py
    ├── test_full_pipeline.py
    └── run_all.sh
```

---

## 2. Группы патчей

| Группа | Модуль | Цель и сигнатура | Действие |
|---|---|---|---|
| **gates** | `cli_gate` | `ldrb w1, [x0,#8]` в проверке CLI gate | Заменяется на `mov w1, #1` (`21 00 80 52`) |
| **gates** | `enterprise_auth` | `EnterpriseAuthValidator.Validate` | Принудительная установка флага валидности |
| **syscalls** | `faccessat` | `syscall.faccessat2` (`aarch64`: sys_439 `0xd28036e0`; `x86_64`: sys_439 `mov eax/edi`) | Ретаргетинг на `faccessat` (`aarch64`: sys_48; `x86_64`: sys_269) |
| **syscalls** | `fchmodat` | `syscall.fchmodat2` (`aarch64`: sys_452 `0xd2803880`; `x86_64`: sys_452 `mov eax/edi`) | Ретаргетинг на `fchmodat` (`aarch64`: sys_53; `x86_64`: sys_268) |
| **sigill** | `sigill_handler` | Вызов `rt_sigaction` в рантайме Go (`aarch64` only) | Игнорирование сигнала `SIGILL` (4) для сохранения обработчика `liblse_compat.so` (пропускается на `x86_64`) |
| **sigsys** | `sigsys_handler` | `runtime.rt_sigaction.abi0` (`x86_64` only) | Возвращает `0` при `sig == 31` (`SIGSYS`), сохраняя seccomp trap-обработчик `libseccomp_compat.so` (пропускается на `aarch64`) |
| **resolv** | `resolv_redirect` | Строки `/etc/resolv.conf` (16 байт) и `/etc/hosts` (10 байт, Go `net/hosts.go`) | Замена на `etc//resolv.conf` и `etc//hosts` без изменения длины |
| **failfast** | `crash_suppressor` | ARMv8.0-A CPU feature check (`0x7701180`) & preinit atomic (`0x7765c60`) (`aarch64` only) | Branch `b +0x64` в обход проверки LSE/CRC/AES и замена `ldaddal` на `ldr`/`str` (пропускается на `x86_64`) |

---

## 3. Оптимизации движков анализа (Заход 1)

1. **`elf_scanner.py`**:
   - Прямая валидация заголовка `e_ident` по смещению 0 с поддержкой поиска встроенных ELF-контейнеров.
   - Поддержка stripped-бинарников (`e_shnum == 0`): автоматический fallback на Program Headers (`PT_LOAD` с флагом `PF_X`).
   - Строгая проверка границ смещений и размеров для секций `.text`, `.shstrtab` и таблиц заголовков.
2. **`pclntab_scanner.py`**:
   - Оптимизированный `find_function`: прямой поиск позиции имени функции в таблице строк `funcnametab`.
   - Внутреннее кэширование результатов поиска функций (`_cache`) в контексте pclntab, исключающее циклы декодирования десятков тысяч строк latin-1 на каждый сисколл.
3. **Zero-Copy в группах патчей**:
   - Полное устранение промежуточных аллокаций `bytes(data)` в циклах сканирования; прямая работа по протоколу буфера (`bytearray` / `memoryview`).
   - Устранение обхода верификации в `crash_suppressor.py`: строгое соблюдение политики fail-closed.

---

## 4. CLI & Python API

### CLI Runner
```bash
# Применение всех патчей к бинарнику:
python3 modules/patches/pipeline.py /path/to/language_server

# С сохранением отчета в manifest:
python3 modules/patches/pipeline.py /path/to/language_server --manifest report.json

# Проверка наличия патчей (exit code 0 / 1):
python3 modules/patches/pipeline.py /path/to/language_server --verify

# Тестовый прогон без записи изменений:
python3 modules/patches/pipeline.py /path/to/language_server --dry-run

# Толерантность к отсутствующим сигнатурам:
python3 modules/patches/pipeline.py /path/to/language_server --allow-missing
```

### Python API
```python
import pipeline

ok = pipeline.run_pipeline(
    target_path="/path/to/language_server",
    verify=False,        # Только верификация
    dry_run=False,       # Прогон без записи на диск
    allow_missing=False, # Не падать при отсутствии сигнатур
    manifest_path=None   # Путь для сохранения JSON-манифеста
)
```

---

## 5. Тестирование

Запуск полного тестового набора:
```bash
bash modules/patches/tests/run_all.sh
```

- `test_byte_replacer.py`: юнит-тесты сопоставления байт и точечной замены.
- `test_elf_scanner.py`: валидация ELF64, fallback на Program Headers для stripped-бинарников и проверка границ.
- `test_pclntab_scanner.py`: валидация кодирования опкодов AArch64 `MOVZ X0, #imm`, прямой поиск в `funcnametab` и кэширование.
- `test_full_pipeline.py`: E2E тест на реальном pristine-бинарнике `language_server` (dry-run, apply, sha256 check, verify, idempotence, fail-closed validation).
