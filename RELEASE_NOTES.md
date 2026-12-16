# Antigravity for Android v2.17.0

## Спецификация пакетов релиза

| Файл пакета | Идентификатор приложения | Порт рантайма | Описание |
| :--- | :--- | :--- | :--- |
| **`antigravity.apk`** | `com.agy` | 45157 | Стандартная редакция с оригинальными проверками Google (чистая версия без модификаций кода аутентификации). |
| **`antigravity-region-bypass.apk`** | `com.agy` | 45157 | Редакция с обходом проверки учетных записей (позволяет авторизоваться под аккаунтами, блокируемыми со стороны Google; требует наличия сетевого туннеля/VPN). |
| **`SHA256SUMS.txt`** | — | — | Криптографические контрольные суммы бинарных файлов. |

---

## Изменения и исправления (v2.17.0)

* **Обновление ядра и веб-интерфейса до официального Google Antigravity `v2.41.1` (`CORE_VERSION=2.41.1`, `2.41.1-6030960702128128`, `APP_VERSION_CODE=30`):**
  * Обновлены `language_server` (`2.40.0` → `2.41.1` для ARM64 и Intel `x86_64`) и веб-ресурсы (`main.js`, `compiled_tailwind.css`, `jetbox.css`, `page_agent_bundle.js`, `page_facade_bundle.js`, `prism_bundle.js`, `prism/components/prism-opencl.min.js`, `symbols-icons/symbol-icon-theme.json`), а также добавлены 16 новых каталогов локализации `web/i18n/*.json`.
  * Включает исправления избыточной записи на диск из `v2.40.1`/`v2.41.1` (инкрементальная дозапись логов фоновых команд и пропуск повторных записей в локальную БД), ручное обновление плана/квот, запуск встроенного браузера из панели Overview, цитирование **Add to Chat** из inline-виджетов, строгое соблюдение корпоративных списков разрешённых URL, 4 новых партнёрских плагина, 13 улучшений и 26 исправлений.
  * **Обновление `modules/patches/groups/failfast/crash_suppressor.py`:** обновлены ARMv8.0-A сигнатуры `TARGET_CPU` и `TARGET_ATOMIC`/`REPLACEMENT_ATOMIC` в секции `.text` под `2.41.1` (все 8/8 групп ELF-патчей пройдены и верифицированы).
  * **Поддержка `chrome.i18n` в `web/patch_main.py`, `mobile_bridge` и `LocalAssetServer.java`:** нормализован префикс загрузки каталогов `i18n` при подключении `./generated/main.js` (`/generated/i18n/` → `/i18n/`), добавлен безопасный fallback `generated/i18n/` → `i18n/` с проверкой канонического пути в `LocalAssetServer.java`, обновлен якорь инъекции **Desktop Mode** в `Appearance` под идентификаторы `chrome.i18n` (`id:"theme"`) с точной подстановкой по смещениям и ограничением `ENABLE_TERMINAL_SANDBOX` только на литералы пресетов (`:`), а `controls.js` (`Android Tools` в настройках) и `voice.js` (авто-переподключение голоса) переведены на локально-независимые DOM-якоря (`#theme`, `#general-interface-layout`, `#remote-control`, `data-testid="voice-mic-warning-reconnect"`).
  * **Исключение лишней распаковки веб-ассетов (`CoreInstaller.isWebExtracted`):** проверка переведена с исключённого при сборке `main.js` на `generated/main.js` и `i18n/en.json`, устраняя повторную распаковку `47.6 МБ` при каждом холодном запуске.

---

## Изменения и исправления (v2.16.0)

* **Обновление ядра и веб-интерфейса до официального Google Antigravity `v2.40.0` (`CORE_VERSION=2.40.0`, `APP_VERSION_CODE=29`):**
  * Обновлены `language_server` (`2.35.2` → `2.40.0` ARM64 и `2.36.0` → `2.40.0` Intel `x86_64`) и веб-ресурсы (`main.js`, `compiled_tailwind.css`, `audio_processor.js`, `diff_worker.js`, `workers/shiki_worker.js`).
  * Новые возможности `v2.36–v2.40`: персональные **Gemini API Keys** (`Settings → Models → API Keys`), **Conversation Forking** (ветвление диалога с любого сообщения), обновленная группировка и закрепление в сайдбаре, мгновенный поиск по настройкам, комментарии к артефактам/планам, кнопка прокрутки вверх в длинных чатах, автоматическое возобновление диалога после перезапуска, нативный просмотр `.ipynb`, плавающий композитор статуса и перенос контекста голосового вызова в чат.
  * **Модернизация патч-пайплайна (`modules/patches/`):** `pclntab_scanner.resolve_go_text_base()` устраняет смещение `runtime.text` (`+0xc0`) в PIE ELF для `faccessat2`/`fchmodat2`; `enterprise_auth.py` переведен на регистро-независимый сканер (`ldrb/tbz/stp` для любых `(xB, wR)`); обновлены сигнатуры `crash_suppressor.py` (ARMv8.0-A CPU check и замена `swpal`+`adrp/add` на non-LSE `ldr`/`str`+`adr`).
  * **Защита веб-патчера `web/patch_main.py` и boot-полифилл `window.process`:** отключен `ENABLE_TERMINAL_SANDBOX` во всех пресетах `2.40.0` (исключая `libloader.so: invalid argument`), восстановлена инъекция `Desktop Mode` в `Appearance` (`id:"theme"`) и добавлен полифилл `window.process` для TanStack Virtual / `vscode-uri`.
* **Универсальный раннер CLI-плагинов Marketplace (`agy-plugin-exec`, `BRIDGE_FORMAT = 11`):**
  * Добавлен `env/overlay/bin/agy-plugin-exec` (`cli`/`run`/`repair`) и сохранение читаемого `SSL_CERT_FILE` во всех Bionic-мостах (`ShellBridgeInstaller`, `EnvInstallScheduler`, `CoreServerService`), обеспечивая стабильную работу `gdrive`/`gdocs`/`gslides`/`gsheets`/`gmail` без изменения SHA-256 подписанных бинарников (через `libloader.so` + аутентифицированный loopback HTTP/HTTPS CONNECT-прокси на Bionic DNS).
* **Исправление `pkg` `Pre-Depends` (`env/pkg/lib/resolver.sh`):**
  * Исправлено объединение колонок `Depends` и `Pre-Depends` через запятую (`,`) вместо пробела — устранен сбой `cannot resolve dependency: zstd openssl (>= 1:4.1.1)` при `pkg install python`.
* **Надежность `agy-daemon`, Shizuku, `AssetUnpacker` и `agy-code-server`:**
  * `agy-daemon`: автоматическое определение `planModel` через `GetCascadeModelConfigData` (совместимость с `language_server v2.36–v2.40+`) и чистый `--json` stdout.
  * `AssetUnpacker`: атомарная замена файлов поверх read-only `0400` `rish_shizuku.dex` и симлинков + перезапись шебангов `#!/bin/sh`.
  * `CoreServerService`: авто-пинг `moe.shizuku.privileged.api.START` при запуске и синхронизация ADB `127.0.0.1:5555` fallback.
  * `agy-code-server`: детектор glibc vs Android Bionic `.node` аддонов на `x86_64`, экспорт `OPENSSL_CONF`, безопасный скан `/proc` и закрытие FD.
* **Root-совместимый fallback для Magisk/KernelSU (`agy-mcp-android v1.3.1`):**
  * В `android_shizuku_exec` и `_try_quick_rish` сохранен приоритет Shizuku `rish` (для устройств без root, таких как Galaxy Z Fold 8 Ultra) и добавлен безопасный fallback на `su -c` с `stdin=DEVNULL` и перехватом труб (исключая ошибку Android 17 Binder PTY `Failed transaction 2147483646` на root-устройствах вроде Googlebook 15), плюс опциональный флаг `prefer_root`.

---

## Изменения и исправления (v2.10.3)

* **Исправление отмены голосового ввода (Voice-to-Text `StreamAudioTranscription`) на IPv4-only Wi-Fi (`resolv_redirect.py`, `DnsCollector.java`, `NetworkConfigWriter.java`, `NetworkMonitor.java`, `AndroidManifest.xml`):**
  * В патч ядра `resolv_redirect` добавлен редирект Go `net/hosts.go` (`/etc/hosts` → `etc//hosts`, 10 байт, для ARM64 и Intel `x86_64`).
  * `DnsCollector` теперь использует DNS-серверы только активной сети (не смешивая недоступные сотовые IPv6 DNS в Wi-Fi `resolv.conf`) и проверяет наличие реального глобального IPv6 default route (`hasActiveIpv6DefaultRoute`).
  * `NetworkConfigWriter` на IPv4-only Wi-Fi автоматически резолвит и записывает IPv4-адреса Google gRPC/ASR эндпоинтов в `files/etc/hosts` (и мгновенно сбрасывает обратно на чистый `hosts` при переходе на IPv6-сотовую сеть), полностью устраняя сбой `dial tcp [2001:4860:...]:443: connect: network is unreachable`, из-за которого голосовой ввод мгновенно отменялся.
  * В `AndroidManifest.xml` добавлены `<queries>` для `android.speech.RecognitionService` и `RECOGNIZE_SPEECH` (для стабильной работы встроенного `SpeechRecognizer` на Android 11–17).
* **Безопасная очистка симлинков и read-only каталогов при обновлении рантайма (`CoreInstaller.wipe`):**
  * Переведена на `Os.lstat()` + `Os.chmod(0700)` + `Os.remove()`, устраняя ошибку `cannot delete .../runtime/termux-data/com.termux/files/usr/glibc`.

---

## Изменения и исправления (v2.10.1)

* **Исправление сборщика `05_stage_assets.py` и страховка `06_package.sh`:**
  * Исправлен парсер флага `--arch <aarch64|x86_64>` в `modules/builder/05_stage_assets.py`, который ранее перезаписывал `staging_dir` аргументом архитектуры (`aarch64`), оставляя `build/staging/assets` пустым при сборке из `build_apk.sh`.
  * В `modules/builder/06_package.sh` добавлена обязательная проверка наличия `assets/{runtime,web,env}` перед упаковкой APK.
* **Полноценная встроенная VS Code IDE (`code-server` 4.149.1 / Code 1.149.1) + Dual-Mode переключатель с офлайн Monaco (`agy-code-server`, `IdeWorkspaceHandler.java`, `LoopbackSidecarProxy.java`, `ide_panel.js`):**
  * Встроенная панель `IDE` (`Ctrl+Shift+E` / `Alt+I` / вкладка `IDE` / Settings → Android Tools) теперь по умолчанию запускает **Full VS Code (`code-server`)** прямо на нативном Android Bionic loopback (`127.0.0.1:18080`, ~130 МБ RSS) с полноценным рабочим пространством VS Code, магазином расширений OpenVSX, полными LSP, встроенным bash-терминалом (`node-pty`), ripgrep-поиском и нативным Git — и позволяет в 1 клик переключаться между **VS Code** и мгновенным офлайн **Monaco**.
  * **Установщик и менеджер `agy-code-server` (`aarch64` и `x86_64`):** автоматическая загрузка нативных пакетов `nodejs-24` + `code-server` из Termux User Repository с проверкой SHA-256, релокацией путей в `$PREFIX`, автоматическим исправлением нативных `.node` аддонов (`spdlog.node`, `watchdog.node`, `watcher.node`, `vscode-sqlite3.node`, `pty.node` из `.pnpm`) для исключения ошибок `dlopen`, а также чистыми настройками по умолчанию (скрытая боковая панель Copilot, bash-профиль, отключенная телеметрия).
  * **Управление жизненным циклом прямо в UI:** переключение воркспейсов, индикатор RAM/порта, кнопка **Full** (открытие VS Code в полноэкранном `LocalPreviewDialog`), кнопка **Stop/Start** для мгновенного освобождения RAM, и карточка установки в 1 клик с живым прогресс-баром на новых устройствах.
  * **Исправление `LoopbackSidecarProxy`:** удаление `Content-Length` (исключающее обрезку gzip-сжатых бандлов вроде `workbench.js` после прозрачной декомпрессии `HttpURLConnection`) и `X-Frame-Options` для встроенных loopback sidecar-приложений.
* **Десктопный буфер обмена, OpenJDK/Gradle пути (`BRIDGE_FORMAT = 10`) и системная RAM (`DeviceHandler`):**
  * В релиз включены портированные исправления: правый клик / буфер обмена `desktop_clipboard.js`, системная память в `DeviceHandler` и корректные переменные `GRADLE_OPTS` / `ANDROID_PREFS_ROOT` для OpenJDK.

---

## Изменения и исправления (v2.9.0)

* **Встроенная Antigravity IDE на базе офлайн Monaco Editor 0.52.2 (`web/ide/`, `IdeWorkspaceHandler.java`, `ide_panel.js`):**
  * Встроен полноценный офлайн редактор **Monaco Editor 0.52.2** (с воркерами TypeScript/JavaScript, JSON, CSS, HTML и подсветкой 70+ языков) прямо в `com.agy` — открывается через боковую вкладку `IDE`, **Settings → Android Tools → Antigravity IDE (Monaco)** или горячие клавиши `Ctrl+Shift+E` / `Alt+I`.
  * **Адаптивный Split-Pane:** на широких экранах (15" OLED Googlebook, развернутый Galaxy Z Fold 8) открывается бок о бок с чатом агента с перетаскиваемым разделителем; на узком внешнем экране — в полноэкранном режиме.
  * **Полный набор IDE-функций:** дерево файлов с ленивой подгрузкой и CRUD (создание/переименование/удаление), **Quick Open (`Ctrl+P`)**, **Command Palette (`Ctrl+Shift+P`)**, поиск по воркспейсу (`Ctrl+Shift+F`), панель **Source Control (Git)** (ветка, Stage/Unstage/Discard, Commit, история коммитов), нативный **Monaco Side-by-Side / Inline Diff Editor**, панель **Problems**, а также кнопка **Ask Agent (`Ctrl+L`)**, вставляющая `@файл#Lстроки` и выделенный код прямо в чат Antigravity.
  * **Безопасный бэкенд (`IdeWorkspaceHandler`):** подключен одновременно к `SystemGatewayServer` (`command: "ide"`) и токен-защищенному асинхронному мосту `AndroidBridge.ideInvoke()` с жесткой изоляцией путей в разрешенных воркспейсах, блокировкой файлов учетных данных, атомарной записью и вызовом `git` строго через `argv` без shell-интерполяции.

---

## Изменения и исправления (v2.8.2)

* **Ускорение `pkg install` (~600x) за счет исправления `rewrite_prefix()` (`env/pkg/lib/util.sh`):**
  * При передаче манифеста файлов `.deb` через `stdin` директории (`lib`, `bin`, `share`, `include`) больше не запускают рекурсивный `grep -r`/`sed -i` по всему `$PREFIX` на каждый распакованный пакет.
* **Исправление гонки cron и дублирования логов в `agy-daemon` (`env/overlay/lib/daemon/{scheduler,executor}.py`):**
  * Добавлена блокировка `TASKS_LOCK` и сохранение `last_cron_min` в `tasks.json` **до** запуска потоков-воркеров (исключен повторный запуск быстрых cron-задач в ту же минуту).
  * Устранено дублирование каждой строки в `daemon.log` при перенаправлении `stdout` в файл лога.
* **Надежная работа Go-утилит (`gh`) и OCR (`tesseract`) из MCP/мостов (`ShellBridgeInstaller`, `agy-mcp-{room,github}`):**
  * Обновлен `BRIDGE_FORMAT = 8`: в Bionic/MCP/Python/Node мосты добавлены `GODEBUG="netdns=cgo"` и `TESSDATA_PREFIX="$PREFIX/share/tessdata"`.
  * В `agy-mcp-room` и `agy-mcp-github` принудительно выставляются `GODEBUG=netdns=cgo` и `SSL_CERT_FILE=$PREFIX/etc/tls/cert.pem`, устраняя `error connecting to api.github.com` из-за унаследованного `GODEBUG=netdns=go` от `language_server`.
* **Фильтрация ложно-фатальных баннеров `liblse_compat` (`CoreEventWatcher.java`):**
  * Штатные строки инициализации `[lse_compat]` (содержащие подстроку `SIGILL`) больше не записываются в `events.jsonl` как `system.error` (`severity=fatal`).

---

## Изменения и исправления (v2.8.1)

* **Медиатека, OCR/Shizuku-фоллбэк, дополнительные MCP и стабильность голоса:**
  * Добавлен инструмент `android_media`, OCR/Shizuku-фоллбэк для защищенных диалогов Android 17, MCP-серверы `agy-mcp-github`, `agy-mcp-room`, `agy-mcp-galaxy`, `WifiLock` с авто-переподключением в `VoiceForegroundService` и поддержка `ACTION_ASSIST`.

---

## Изменения и исправления (v2.8.0)

* **Проактивное ядро 24/7 (`BootCompletedReceiver`, `ProactiveAlarmReceiver`, исправление запуска `agy-daemon`):**
  * Добавлен `BootCompletedReceiver` (`BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `QUICKBOOT_POWERON`), автоматически поднимающий `CoreServerService`, `agy-daemon` и точные будильники после перезагрузки смартфона или самообновления APK.
  * Добавлен `ProactiveAlarmReceiver` на базе `AlarmManager.setExactAndAllowWhileIdle` с сохранением расписания в `exact_alarms.json` для точных утренних брифингов и напоминаний даже в режиме глубокого сна Android Doze.
  * Исправлен запуск `agy-daemon` в `CoreServerService` и `ShellBridgeInstaller` (`BRIDGE_FORMAT = 7`) через прямой вызов Bionic `python3` с корректным окружением `LD_LIBRARY_PATH`/`SSL_CERT_FILE`, добавлена команда `agy-daemon dispatch-prompt`.
* **Журнал истории уведомлений и движок VIP-правил пробуждения (`AgyNotificationListenerService`):**
  * Добавлено энергонезависимое кольцевое хранилище входящих уведомлений (`files/logs/notification_history.jsonl` с автокомпактификацией и дедупликацией) — даже смахнутые письма и сообщения остаются доступны для дайджестов.
  * Добавлен движок `vip_rules` с защитой бюджета прерываний (`cooldown_sec`) и тихими часами (`quiet_hours`), способный мгновенно пробуждать ИИ-каскад через ConnectRPC при получении важных писем/сообщений.
* **Нативные провайдеры персонального контекста (`PersonalAssistantHandler`, `PermissionRequestActivity`):**
  * Добавлен прямой доступ `<10 мс` к телефонной книге (`ContactsContract`), единому календарю устройства (`CalendarContract.Instances` — объединяет рабочий **Microsoft Outlook**, **Google Calendar** и **Samsung Calendar** с раскрытием повторяющихся встреч), системным будильникам/таймерам (`AlarmClock`), геолокации (`LocationManager`) и истории SMS/звонков (`Telephony.Sms`, `CallLog.Calls`).
* **Долговременная память «Second Brain» (`MemoryStore` SQLite FTS5) и 26 MCP-инструментов:**
  * Реализовано локальное полнотекстовое хранилище `assistant.db` (SQLite WAL + FTS5 BM25 + автогенерация `MEMORY_SNAPSHOT.md`) для людей/коллег, проектов, обязательств со сроками (`due_at`), предпочтений и карьерного портфолио (`career_win`).
  * MCP-сервер `agy-mcp-android` (`v1.2.0`) расширен до **26 инструментов** (`android_contacts`, `android_device_calendar`, `android_alarms`, `android_location`, `android_comms_history`, `android_memory`, а также `history`/`vip_rules` в `android_notifications`), добавлены встроенные скиллы `executive-assistant` и `career-edtech-copilot`.

---

## Изменения и исправления (v2.7.0)

* **Нативный автономный Android Phone Agent (`AgyAccessibilityService`, `AgyNotificationListenerService`, `PhoneAgentHandler`):**
  * Добавлен постоянный системный сервис доступности `AgyAccessibilityService` (`@xml/accessibility_service_config`), обеспечивающий мгновенное чтение семантического дерева UI любых приложений (`ui_tree`), клики по тексту/описанию/`view_id`, ввод текста с отправкой IME Enter, скролл, мультитач-жесты (`tap`, `long_press`, `swipe`), глобальные системные действия (`back`, `home`, `recents`, `notifications`, `quick_settings`, `split_screen`, `lock_screen`) и захват PNG-скриншотов через API Android 11+ (`takeScreenshot` + `HardwareBuffer`) без зависимости от ADB/Shizuku после перезагрузки устройства.
  * Добавлен сервис `AgyNotificationListenerService` для чтения активных уведомлений любых приложений, открытия `contentIntent`, очистки уведомлений, нажатия кнопок действий и отправки мгновенных inline-ответов (`RemoteInput` для SMS, мессенджеров и почты).
  * Добавлен `PhoneAgentHandler` в `SystemGatewayServer` (`ui_status`, `ui_tree`, `ui_action`, `ui_screenshot`, `notifications_list`, `notification_action`, `apps_list`, `app_launch`, `send_intent`, `open_settings`) и разрешения `QUERY_ALL_PACKAGES`, `SYSTEM_ALERT_WINDOW`, `REQUEST_INSTALL_PACKAGES` в `AndroidManifest.xml`.
* **Расширение MCP-сервера `android-device` до 20 инструментов и скилл `android-phone-agent`:**
  * В `agy-mcp-android` (`v1.1.0`) добавлены 7 новых инструментов: `android_agent_status`, `android_ui_tree`, `android_ui_act`, `android_screenshot`, `android_apps`, `android_intent` и `android_notifications` (с автоматическим резервным переключением на Shizuku `uiautomator`/`input`/`screencap`, если Accessibility еще не включен).
  * Добавлен встроенный скилл `android-phone-agent` (`Perceive -> Act -> Verify`) в `modules/core/seed/skills/` и `env/overlay/etc/antigravity/skills/`.
* **Надежные Bionic Python MCP-мосты и разрешение симлинков `pkg`:**
  * В `ShellBridgeInstaller` (`BRIDGE_FORMAT = 6`) мосты `runtime/bin/agy-mcp-android` и `runtime/bin/agy-mcp-browser` переведены на прямой вызов `"$PREFIX/bin/python3" "$PREFIX/bin/agy-mcp-*"`, а в `EnvInstaller` гарантирована установка бита исполнения на `$PREFIX/bin` при каждом старте.
  * В `env/pkg/pkg` добавлено разрешение `readlink -f "$0"` и резервный путь `$PREFIX/libexec/pkg/lib` для корректного вызова `pkg` через симлинк или обертку.

---

## Изменения и исправления (v2.6.0)

* **Core & Web UI v2.35.2:** Обновлены ядро `language_server` и встроенный веб-бандл до официального релиза Antigravity `v2.35.2` (`aarch64`), обновлены сигнатуры `crash_suppressor` и проверены все 8 групп ELF-патчей (`fail_closed: true`).
* **Адаптивное разрешение и полноширинный сайдбар на внешнем экране складных смартфонов (Samsung Galaxy Z Fold 8 Ultra / Foldables):**
  * В `AndroidManifest.xml` включены `android:resizeableActivity="true"`, `android.max_aspect=3.0` и `android.supports_size_changes=true` для нативной развертки на внешнем экране `21:9` (`1080×2520`, `384dp`) без черных полос, а в `MainActivity.onConfigurationChanged` добавлена мгновенная синхронизация viewport/layout при складывании и раскладывании экрана.
  * В `WebSettingsFactory` сохранено четкое 1:1 `dp`-масштабирование в Desktop Mode без мыльного `overview`-зума, а в `web/patch_main.py` и `web_optimizations` режим сайдбара и боковой панели переведен в `RESPONSIVE` с защитой ширины `[256..456px]` и выдвижным оверлеем `min(308px, 86vw)` на экранах `< 768px` (устранено сжатие левого сайдбара до `75px` на закрытом внешнем экране Fold).
* **Восстановление стримов после сна/складывания и защита RPC (`bridge.core.js`):** Портированы `resume-stream-recovery.js` и `online-and-notifications.js` — мгновенное переподключение зависших ConnectRPC-стримов (`40ms` вместо `1000ms`), подавление ложного баннера «No internet» в Android WebView и ограничение стартовых повторов неидемпотентных POST-запросов после готовности UI.
* **Отключение вечного кэширования локальных ассетов (`LocalAssetServer`):** Заголовок `Cache-Control: immutable` заменен на `no-store, no-cache, must-revalidate`, чтобы WebView всегда подхватывал свежие `main.js` и CSS сразу после обновления APK поверх.
* **Защита `ExecHandler` от OOM и зависших процессов:** Добавлены лимит буферов `stdout`/`stderr` (`256 КБ`), немедленное закрытие `stdin`, принудительное завершение `destroyForcibly()` по таймауту и корректное закрытие потоков.
* **Ускорение `pkg` и авто-симлинки OpenJDK:** Добавлена параллельная предзагрузка `.deb`-пакетов (до 4 потоков), исправлено удаление файлов в `pkg remove` и реализовано автоматическое создание симлинков `lib/jvm/java-*-openjdk/bin/*` в `$PREFIX/bin` (и мостов `runtime/bin`) при `pkg install` и `agy-fix-paths`.
* **Кликабельные уведомления и чистая синхронизация тем:** В `NotificationHandler` добавлен `PendingIntent` запуска `MainActivity` по тапу на уведомление, `agy-notify` переведен на приоритетную отправку через локальный `SystemGatewayServer` (работает даже без Shizuku), а `theme_sync` защищен от перезаписи системного режима темы на этапе загрузки.

---

## Изменения и исправления (v2.5.0)

* **Core & Web UI v2.34.0 (`/swarm`, Remote Agents, Voice Mode, Rich Approvals, Clipboard Image Paste, Native Android & Browser MCPs):** Обновлены ядро `language_server` и веб-бандл до `v2.34.0`, добавлены голосовой режим, вставка изображений и скриншотов из буфера обмена/Gboard, нативные MCP-серверы `android-device` и `chrome_devtools`, панель дополнительных клавиш и Share Sheet.
* **Отключение неподдерживаемой десктопной песочницы на Android (Issues #40, #41):** В `web/patch_main.py` отключен флаг `enableTerminalSandbox` для пресетов `Default` и `Auto`, устраняя ошибку `fork/exec .../libloader.so: invalid argument` при первом вызове `run_command`.
* **Исправление выбора папок Downloads (`DocumentsContractHelper`, Issue #41):** Добавлена обработка префиксов `raw:` и виртуальных идентификаторов провайдера `com.android.providers.downloads.documents` (`msd:`, числовые ID).
* **Улучшение мостов Bionic и окружения шелла (PR #36 + Userspace Fixes):** Приоритет `SHELL` переведен на мост `runtime/bin/bash`, в мосты добавлены `GODEBUG=netdns=cgo`, `NODE_EXTRA_CA_CERTS` и `GIT_SSL_CAINFO`, в `pkg` и `agy-fix-paths` добавлено переписывание симлинков Termux (исправление SSL в `python-pip`), а `rish_shizuku.dex` включен в `env/overlay/share/rish/` из коробки.

---

## Изменения и исправления (v2.4.1)

### 1. Поддержка встроенного веб-терминала и спавнера PTY (PR #19)
* **Низкоуровневый бинарный патч PTY-шеллы:** Устранено аварийное завершение терминала из-за отсутствия `/bin/bash` на Android. Реализован модульный бинарный патч с сохранением длины строки (`/bin/bash` ➔ `/bin///sh`, ровно 9 байт), безопасно перенаправляющий запросы спавнера ядра в системный шелл Android без сдвига смещений ELF-секций.
* **Приоритетная иерархия `$SHELL` в супервизоре процесса (`CoreEnvironment`):** Вместо жестко заданного `runtime/bin/bash` выстроена отказоустойчивая цепочка разрешения шелла:
  1. `$PREFIX/bin/bash` (полноценный bash окружения пользователя со всей поддержкой `.bashrc`, автодополнения и истории);
  2. `runtime/bin/bash` (встроенный bridge-рантайм);
  3. `/system/bin/sh` (гарантированный системный шелл Android).
* **Эмуляция терминала и база `terminfo`:** В окружение процесса добавлен экспорт `TERM=xterm-256color` и автоматическое подключение каталога `TERMINFO` из `$PREFIX/share/terminfo`, что предотвращает артефакты и искажения цветов и управляющих последовательностей ANSI в интерактивных консольных программах (`nano`, `htop`, mc).

### 2. Повышение стабильности локальной сборки пакетов (AAPT)
* В этапы сборки ресурсов `modules/builder/02_r_java.sh` и `modules/builder/06_package.sh` добавлен экспорт `export ANDROID_DATA="${ANDROID_DATA:-/data}"`. Это устраняет сбои компилятора `aapt` с кодом `SIGABRT (134)` при сборке APK непосредственно внутри ARM64 Android userspace.

---

## Ранее реализованные ключевые возможности (v2.4.0)

### 1. Безопасность и изоляция данных (Issue #6)
* Из релизных сборок полностью удален атрибут `android:debuggable="true"`.
* Устранена уязвимость, позволявшая локальному пользователю или стороннему приложению через `run-as com.agy` считывать OAuth-токены сессий и внутренние файлы конфигурации.
* Флаг отладки изолирован исключительно в dev-сборке (`com.agy.dev`).

### 2. Системный диалог выбора файлов (Issue #8)
* Устаревший ограниченный интерфейс Storage Access Framework (SAF) заменен на нативный системный Intent-селектор Android.
* Обеспечен прямой доступ к файлам, изображениям, видео и архивам из Галереи, Google Фото и любых сторонних файловых менеджеров.
* Реализовано автоматическое сохранение постоянных разрешений на чтение (`Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION`).

### 3. Совместимость с процессорами архитектуры ARMv8.0-A
* Добавлена библиотека динамической эмуляции атомарных инструкций `liblse_compat.so` и низкоуровневый перехватчик `sigill_handler`.
* Устранены аварийные завершения с кодом `SIGILL: illegal instruction` на устройствах с чипсетами Qualcomm Snapdragon 680/685 (Cortex-A53 / Redmi Note 12).

### 4. Оптимизация авторизации OAuth
* Полностью устранен дисковый опрос (polling с интервалом 80 мс) и создание промежуточных файлов при входе в учетную запись.
* Захват URL авторизации переведен на прямой перехват стандартного потока вывода ядра (stdout) с мгновенной отправкой Intent в системный браузер.

### 5. Аппаратный интерфейс фонарика
* Добавлена консольная утилита управления вспышкой камеры: `torch on` / `torch off`.

### 6. Фоновый планировщик задач (`agy-daemon`)
* Реализован системный микро-демон (<10 МБ RAM, 0% CPU в режиме ожидания) для выполнения отложенных и периодических задач по расписанию (cron, интервалы).
* Добавлена поддержка отслеживания изменений файлов и отправка нативных уведомлений в панель Android через `agy-notify`.

### 7. Диагностика запуска ядра
* В интерфейс ошибки инициализации сервера добавлены действия «Copy Logs» и «Save Logs» для быстрого экспорта журнала сбоя в буфер обмена или файл.

### 8. Модульная структура конвейера сборки
* Исходный код разнесен по изолированным модулям: `modules/patches`, `modules/runner`, `modules/builder`.
* Внедрена аргументная передача параметров компиляторам `@java_sources.txt` и `@class_files.txt`, исключающая ошибку переполнения буфера командной строки ядра Linux (`ARG_MAX` / `E2BIG`).

---

## Обновление и совместимость

Все сборки подписаны постоянным ключом проекта. Обновление устанавливается поверх предыдущих версий 2.x без удаления приложения. Пользовательские проекты в каталоге `Documents`, рабочее окружение и сессии полностью сохраняются.
