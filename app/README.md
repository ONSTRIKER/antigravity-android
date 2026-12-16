# Архитектура Android-слоя Antigravity (`app/`)

Модуль `app/` представляет собой нативный Android-хост (Native Host Shell) для среды **Antigravity v2.4+ (Android ARM64, Bionic + Glibc userspace, targetSdk 28 / minSdk 24)**. 

Хост отвечает за запуск и супервизию Go-ядра `language_server`, предоставление защищенного UI-контейнера на базе Chromium WebView, локальный HTTP-шлюз системных функций (System Gateway Server) и интеграцию с платформой Android (уведомления, энергосбережение, буфер обмена, хранилище, Shizuku/rish).

---

## 1. Общая архитектура компонентов

```mermaid
graph TD
    subgraph UI_Layer ["Слой представления (UI Layer)"]
        LDA["LauncherDarkActivity / LauncherLightActivity"] --> MA["MainActivity"]
        MA --> SC["SplashController (NativeSplashDotsView / Lazy WebView)"]
        MA --> WVH["WebViewHost (Chromium WebView)"]
        WVH --> AWVC["AgyWebViewClient (OAuth & Asset Interceptor)"]
        WVH --> AWCC["AgyWebChromeClient (Console, Files, Popups)"]
        WVH --> LAS["LocalAssetServer (Внутрипроцессная раздача files/web/)"]
        WVH --> AHI["AppHtmlInjector (Инжекция __APP_CONFIG__ и токенов)"]
    end

    subgraph Bridge_Layer ["Bridge & Security"]
        MA --> AB["AndroidBridge (JavascriptInterface 'Android')"]
        AB --> UB["UiBridge (onUiReady, fatal errors, desktop mode)"]
        AB --> TB["ThemeBridge (Синхронизация тем)"]
        AB --> EB["EngineBridge (Статус и параметры ядра)"]
        AB --> ECJ["EngineConfigJson (Сериализация конфигурации)"]
    end

    subgraph Core_Layer ["Фоновые сервисы и супервизия (Core Layer)"]
        CSS["CoreServerService (Foreground Service + WakeLock)"]
        CSS --> CPS["CoreProcessSupervisor (Управление жизненным циклом ядра)"]
        CPS --> CL["CoreLauncher (Установка фазы 1 и запуск процесса)"]
        CPS --> CRP["CoreReadyProbe (Зондирование https://127.0.0.1:port)"]
        CPS --> OUW["OpenUrlWatcher (Перехват OAuth/URL из stdout потока)"]
        CPS --> LS["Процесс language_server (Glibc / ARM64)"]
        CSS --> AGD["Фоновый демон agy-daemon (CLI Task Engine)"]
    end

    subgraph Gateway_Layer ["Системный шлюз (System Gateway)"]
        CSS --> SGS["SystemGatewayServer (HTTP Server на 127.0.0.1:45161)"]
        SGS --> GD["GatewayDispatcher"]
        GD --> NH["NotificationHandler (Каналы задач и алертов)"]
        GD --> BH["BrowserHandler (Открытие системного браузера)"]
        GD --> PH["PowerHandler (Управление частичными WakeLock)"]
        GD --> CH["ClipboardHandler (Чтение/запись системного буфера)"]
        GD --> DH["DeviceHandler (Батарея, сеть, вибро, тосты)"]
        GD --> EH["ExecHandler (Локальное выполнение команд, rish и piped-fd su root fallback)"]
    end

    subgraph Platform_Layer ["Интеграция с Android"]
        AFP["AppFileProvider (${applicationId}.fileprovider)"]
        DCH["DocumentsContractHelper (SAF primary:, raw: и Downloads URI -> /storage/...)"]
        SHB["ShizukuBridge / RishExecutor (ADB Shell uid=2000 + piped-fd su fallback на root-устройствах)"]
        LIS["LauncherIconSwitcher (Динамическая смена иконки)"]
    end

    WVH -.->|JS Call| AB
    LS -.->|Stdout Stream| OUW
    AGD -.->|JSON over HTTP| SGS
    NH -.->|Android Notifications| Platform_Layer
    EH -.->|Elevated Shell| SHB
```

---

## 2. Ключевые подсистемы

### 2.1. Фоновые сервисы и управление ядром (`com.agy.core`)

Ядро системы (`language_server`) компилируется под Linux/Glibc и выполняется в окружении Android через кастомный загрузчик `libloader.so` с эмуляцией инструкций LSE (`liblse_compat.so`).

- **`CoreServerService` и `VoiceForegroundService`**: 
  - `CoreServerService` запускается как `ForegroundService` с типом `dataSync` и иконкой в трее (`ForegroundNotification`), удерживая CPU WakeLock (`WakeLockHolder` с `PARTIAL_WAKE_LOCK`) для непрерывной работы агента при выключенном экране, управляет жизненным циклом супервизора ядра, HTTP Gateway и фонового демона `agy-daemon`, а также отправляет резервный broadcast `moe.shizuku.privileged.api.START` (`nudgeShizukuIfStopped`), если Shizuku установлен, но ещё не запущен после перезагрузки.
  - `VoiceForegroundService` поддерживает фоновые голосовые сессии Live Voice Call и диктовку с `PARTIAL_WAKE_LOCK`, `WifiManager.WIFI_MODE_FULL_LOW_LATENCY` (`WifiLock`, предотвращающим обрывы gRPC-стрима энергосбережением Wi-Fi на Android 14–17) и мягким аудиофокусом.
- **`CoreLauncher`**:
  - Управляет установкой фазы 1 (распаковка и верификация ядра) и запуском нативного процесса.
  - Содержит `killOrphanCoreProcesses()`: сканирует `/proc` и принудительно завершает (`SIGKILL`) любые зависшие orphan-процессы `language_server` от предыдущих сессий перед стартом, исключая ошибку `EADDRINUSE` (`listen: address already in use`) на фиксированных loopback-портах 45157/45158.
- **`CoreProcessSupervisor`**:
  - Запускает ядро в выделенном рабочем потоке (`CoreServerThread`).
  - Непрерывно стримит объединенный поток stdout/stderr в `files/logs/core.log` и кольцевой буфер `LogRingBuffer`.
  - Реализует политику самовосстановления (`CoreRestartPolicy`): экспоненциальный backoff при неожиданном падении (до 3 перезапусков). Если ядро проработало стабильно более 60 секунд (`SUSTAINED_READY_MS`), счетчик падений обнуляется.
  - При фатальных ошибках фиксирует детальный стек в `CrashRecorder`.
- **`CoreReadyProbe`**:
  - Выполняет опрос готовности локального HTTPS порта с таймаутом до 60 секунд (`READY_TIMEOUT_MS = 60000`) для стабильного первого холодного запуска на процессорах ARMv8.0-A (Snapdragon 660 и др.).
  - Выполняет криптографический Certificate Pinning по SHA-256 дайджесту сертификата `@raw/agy_core_cert`.
- **`OpenUrlWatcher`**:
  - Решает проблему перехвата OAuth-авторизации Google (Google блокирует авторизацию внутри встроенного WebView).
  - Считывает строки вывода `language_server` в реальном времени, выявляя маркеры `AGY_OPEN_URL=`, `ANTIGRAVITY_OPEN_URL:` и ссылки `accounts.google.com`.
  - Перенаправляет пользователя в дефолтный внешний браузер через `CustomTabLauncher`.
  - Также слушает защищенный broadcast `com.agy.ACTION_OPEN_URL`.

### 2.2. WebView, UI и загрузка приложения (`com.agy.ui`)

- **Двухфазная схема запуска (Splash & Ready Flow)**:
  1. `MainActivity` стартует с нативным Canvas-экраном (`NativeSplashDotsView`), не инициализируя тяжелый Chromium WebView для анимации трех точек (экономия ~40 МБ RAM).
  2. Параллельно `CoreServerService` распаковывает ядро и ожидает готовности локального HTTPS порта (зонд `CoreReadyProbe`).
  3. После ответа порта `WebViewHost.loadApp()` инжектирует HTML и конфигурацию.
  4. Скрытие сплэша происходит только по сигналу первого рендера из JavaScript (`window.Android.onUiReady()`), исключая мерцание белого экрана.
- **`LocalAssetServer`**:
  - Перехватывает вызовы `shouldInterceptRequest` в `AgyWebViewClient` для Same-Origin адреса `https://127.0.0.1:<port>/*`.
  - Статические файлы (`files/web/*`) отдаются напрямую из локального хранилища приложения с заголовком `Cache-Control: no-store, no-cache, must-revalidate` (исключая залипание старых JS/CSS после обновления APK поверх), не нагружая Go-сервер ядра. Запросы `generated/i18n/*` при отсутствии файла безопасно перенаправляются на `i18n/*` (с проверкой канонического пути внутри `files/web/`) для совместимости с загрузчиком локализаций `2.41+`. RPC и веб-сокеты (`/exa.*`, `/jetski.*`, streaming) прозрачно пропускаются к ядру.
- **Поддержка складных экранов (Foldables / Galaxy Z Fold Cover & Inner Displays)**:
  - В `AndroidManifest.xml` включены `android:resizeableActivity="true"`, `android.max_aspect=3.0` и `android.supports_size_changes=true`, а `MainActivity.onConfigurationChanged` выполняет синхронизацию `requestLayout()` и CSS-переменных `--agy-vvh`/`--agy-vvw` при переключении между внешним и внутренним экранами без перезапуска сессии.
- **`AppHtmlInjector`**:
  - Внедряет в `<head>` веб-бандла строгую директиву Content-Security-Policy (CSP).
  - Инициализирует глобальные объекты `window.__APP_CONFIG__`, `window.__AG_ENDPOINTS__`, `window.__AG_CSRF__` и одноразовый криптографический токен `blobBridgeToken`.
- **Файловый пикер и загрузки (`FileDownloader`)**:
  - Обрабатывает загрузки обычных файлов и Base64 Blobs (`saveBlob`).
  - Поддерживает выбор файлов и папок через Storage Access Framework (SAF) и сохранение персистентных разрешений (`takePersistableUriPermission`).

### 2.3. Системный шлюз (`com.agy.gateway`)

Встроенный высокопроизводительный HTTP-сервер (`SystemGatewayServer`), слушающий строго на `127.0.0.1:45161` (с авто-фоллбэком на порт `+2` при занятости). Номер порта сохраняется в `files/logs/gateway.port`.

Шлюз обеспечивает мост между окружением Linux (bash-скрипты, CLI-утилиты `agy-notify`, `agy-daemon`) и нативными Android API:

| Команда | Обработчик | Описание |
| :--- | :--- | :--- |
| `notify` | `NotificationHandler` | Публикация, обновление прогресса и отмена кликабельных Android-уведомлений (`PendingIntent` -> `MainActivity`) в каналах `agy_tasks`, `agy_alerts` и `agy_subagents`. |
| `open_url` | `BrowserHandler` | Открытие внешних ссылок и системных документов через `UriDispatcher`. |
| `wakelock` | `PowerHandler` | Захват и освобождение именованных частичных WakeLock'ов для длительных скриптов. |
| `clipboard` / `clipboard_set` | `ClipboardHandler` | Асинхронное чтение и запись в системный буфер обмена на UI-потоке. |
| `system_info` | `DeviceHandler` | Сбор телеметрии: уровень заряда батареи, статус зарядки, тип сети, свободный диск, системная оперативная память (`ActivityManager.MemoryInfo`: `memory_free_mb`, `memory_total_mb`) и JVM heap (`jvm_heap_free_mb`). |
| `vibrate` | `DeviceHandler` | Тактильный отклик (Haptic Feedback) заданной длительности. |
| `toast` | `DeviceHandler` | Отображение нативных всплывающих сообщений (Toast). |
| `ui_status` / `ui_tree` / `ui_action` / `ui_screenshot` | `PhoneAgentHandler` (`AgyAccessibilityService`) | Межприложенческий Phone Agent: семантическое дерево UI, клики/ввод текста/скролл/жесты, глобальная навигация и нативные скриншоты API 30+ без ADB/Shizuku. |
| `notifications_list` / `notification_action` / `notification_history` / `vip_rules` | `PhoneAgentHandler` (`AgyNotificationListenerService`) | Чтение активных и исторических уведомлений (`notification_history.jsonl`), VIP-правила пробуждения ИИ с бюджетом прерываний и отправка inline-ответов (`RemoteInput`). |
| `apps_list` / `app_launch` / `send_intent` / `open_settings` | `PhoneAgentHandler` | Поиск и запуск установленных приложений, отправка системных `Intent` / deep-link URI и переход к экранам настроек Android. |
| `contacts` / `device_calendar` / `alarms` / `location` / `comms_history` / `assistant_permissions` | `PersonalAssistantHandler` (`ProactiveAlarmReceiver`, `PermissionRequestActivity`) | Персональный ассистент: контакты (`ContactsContract`), единый календарь устройства (`CalendarContract`: Outlook + Google + Samsung), точные будильники `AlarmManager`, геолокация и история SMS/вызовов. |
| `exec` | `ExecHandler` | Выполнение команд в шелле (`/system/bin/sh` или повышенный `rish` через Shizuku) с лимитом вывода `256 КБ`, закрытием `stdin`, принудительным `destroyForcibly()` по таймауту и захватом потоков. |
| `/gateway/status` | `SystemGatewayServer` | Проверка состояния шлюза (health check). |
| `/gateway/logs` | `SystemGatewayServer` | Чтение последних строк системного лога из кольцевого буфера памяти. |
| `/gateway/commands` | `SystemGatewayServer` | История выполненных шлюзом команд и их статусов. |
| `/gateway/crash` | `SystemGatewayServer` | Диагностический снимок последнего падения ядра. |

### 2.4. Безопасность и JavaScript Bridge (`com.agy.bridge`)

Класс `AndroidBridge` предоставляет минимальный, жестко изолированный интерфейс для фронтенда (`@JavascriptInterface`).

- **Защита от сторонних фреймов:** Опасные операции (`onUiReady`, `onUiError`, `saveBlob`, `readClipboardImage`, `readClipboardText`, `writeClipboardText`) требуют передачи криптографического токена `blobBridgeToken`, известного только доверенному верхнеуровневому документу. Сравнение токенов производится через `MessageDigest.isEqual` во избежание timing-атак.
- **Изоляция:** Из интерфейса `AndroidBridge` исключен доступ к выполнению шелла, отправке произвольных нотификаций и прямому доступу к Shizuku. Все привилегированные операции вынесены в локальный шлюз `SystemGatewayServer`.

### 2.5. Динамические иконки и темы (`com.agy.theme`)

- **Архитектурный паттерн Duolingo-style Launcher:**
  Вместо `activity-alias` в манифесте объявлены два реальных Activity:
  - `LauncherDarkActivity extends MainActivity` (тема `@style/SplashThemeDark`)
  - `LauncherLightActivity extends MainActivity` (тема `@style/SplashThemeLight`)
  Это необходимо для того, чтобы системный Window Splash на Android 12+ (API 31) отображал правильный цвет фона и логотип в соответствии с выбранной темой приложения, а не системной темой дня/ночи.
- **`LauncherIconSwitcher`**:
  Переключает включенное состояние (`setComponentEnabledSetting`) между активностями с флагом `DONT_KILL_APP` строго в момент ухода приложения в фон (`onStop`), предотвращая сброс сессии пользователя.

---

## 3. Результаты аудита и рекомендации

### 3.1. Утечки памяти (Memory Leaks)
1. **Утечка `MainActivity` через `UiBridge` (ИСПРАВЛЕНО):** В `MainActivity.onDestroy()` добавлен вызов `androidBridge.setActivity(null)`. В `UiBridge` и `AndroidBridge` ссылки на `MainActivity` заменены на `WeakReference<MainActivity>`, что предотвращает утечку активити при смене ориентации и пересоздании.
2. **Утечка WebView в `PopupWindowHandler` (ИСПРАВЛЕНО):** При срабатывании `window.open` после передачи URL во внешний браузер через `oauth.openInBrowser()` вызывается `popup.destroy()`, освобождая нативные ресурсы WebView всплывающего окна.
3. **Статическая ссылка на Base64 в `FileDownloader`:** Поле `private static DownloadTask pendingTask` удерживает до 64 МБ Base64 данных при ожидании диалога разрешений. Если пользователь нажимает "Отмена", память не освобождается.
   - *Рекомендация:* Сохранять временный файл на диск вместо удержания строки в памяти, либо сбрасывать задачу по таймауту.
4. **Накопление объектов `WakeLock` в `PowerHandler` (ИСПРАВЛЕНО):** Реализована автоматическая очистка неактивных или отпущенных блокировок (`!lock.isHeld()`) через метод `cleanupUnheld()`, а также удаление блокировок из `ConcurrentHashMap` при проверке `status` и после `acquire`, что устраняет утечку памяти при истечении таймаута (`timeout_ms`).
5. **Защита от OOM в `SystemGatewayServer` (ИСПРАВЛЕНО):** В методе `readHeaderLine` добавлен лимит максимальной длины строки заголовка (8192 байта), предотвращающий DoS/OOM при отправке бесконечных заголовков.

### 3.2. Мертвый код (Dead Code)
Следующие классы удалены из проекта (не использовались ни одним компонентом):
- `com.agy.bridge.ShellBridge` (удален)
- `com.agy.bridge.ExternalUrlBridge` (удален)
- `com.agy.bridge.NotificationBridge` (удален)
- `com.agy.install.ChmodRunner` (удален)
- `com.agy.oauth.AuthReloader` (удален)
- `com.agy.oauth.AuthTokenPoller` (удален)
- `com.agy.ui.lifecycle.DeepLinkForwarder` (удален)
- `com.agy.ui.splash.SplashLoadingHtml` (удален)
- `com.agy.util.LoopbackHost` (удален)
- `com.agy.util.PackageInspector` (удален)

### 3.3. Костыли с путями и IPC
- **Интеграция `ExecHandler` с `rish` (ИСПРАВЛЕНО):** В `ExecHandler` реализован автоматический поиск пути к бинарнику `rish` (проверка `$PREFIX/bin/rish`, `files/runtime/bin/rish`), обязательная передача `RISH_APPLICATION_ID` (`context.getPackageName()`) для авторизации Shizuku и сброс потенциально конфликтующего `LD_LIBRARY_PATH`.
- **Хардкод `/storage/emulated/0/` (ИСПРАВЛЕНО):** В `DocumentsContractHelper` и `LogExporter` жестко прописанный путь первичного пользователя заменен на `Environment.getExternalStorageDirectory().getAbsolutePath()`, гарантируя корректную работу в рабочих профилях (Work Profile) и для мультипользовательских окружений (`/storage/emulated/<userId>/`).
- **Уязвимость `AppFileProvider` (ИСПРАВЛЕНО):** В `getFileForUri` добавлена проверка канонического пути (`file.getCanonicalPath()`) против разрешенных каталогов песочницы (`filesDir`, `cacheDir`, `dataDir`, `getExternalStorageDirectory()`, `getExternalFilesDir()`), защищающая от атак типа Path Traversal (`../`).
- **Ложно-фатальные события `liblse_compat`/`libseccomp_compat` и мосты `ShellBridgeInstaller` (ИСПРАВЛЕНО):** В `CoreEventWatcher` исключены из классификации `system.error` (`severity=fatal`) штатные баннеры инициализации `[lse_compat]` (`SIGILL` на ARM64) и `[seccomp_compat]` (`SIGSYS` на Intel `x86_64`); в `ShellBridgeInstaller` (`BRIDGE_FORMAT = 10`) добавлены `GODEBUG="netdns=cgo"` (для Bionic Go-утилит вроде `gh`), `TESSDATA_PREFIX="$PREFIX/share/tessdata"`, `ANDROID_USER_HOME`, `ANDROID_PREFS_ROOT`, `ANDROID_SDK_HOME` и `GRADLE_OPTS` (`-Duser.home` / `-Djava.io.tmpdir`) во все Bionic/MCP/Python мосты.
- **Исправление Voice-to-Text (`StreamAudioTranscription`) на IPv4-only Wi-Fi (`DnsCollector` + `NetworkConfigWriter` + `NetworkMonitor` + `resolv_redirect`):** `DnsCollector` изолирует DNS активной сети и определяет наличие глобального IPv6 default route (`hasActiveIpv6DefaultRoute`). На IPv4-only Wi-Fi `NetworkConfigWriter` асинхронно резолвит IPv4-адреса Google gRPC/ASR эндпоинтов в `files/etc/hosts` (читаемый ядром через патч `etc//hosts`), исключая обрыв gRPC-потока с `connect: network is unreachable` на недоступных `AAAA`-записях. В `AndroidManifest.xml` добавлены `<queries>` для `RecognitionService`.
- **Безопасная очистка симлинков и read-only каталогов при обновлении рантайма (`CoreInstaller.wipe`):** Переведена на `Os.lstat()` + `Os.chmod(0700)` + `Os.remove()`, что предотвращает сбой `cannot delete .../runtime/termux-data/com.termux/files/usr/glibc` из-за битых (dangling) симлинков, симлинков за пределы `filesDir` или каталогов с правами `0555` при обновлении APK на `x86_64`/`aarch64`.
- **Атомарная распаковка оверлея поверх `0400`-файлов и симлинков (`AssetUnpacker.copyFile` + `TermuxShebangRewriter`):** `AssetUnpacker.copyFile()` пишет через временный файл и атомарный `Os.rename()` с сохранением прав (`0400` для `.dex`, таких как `rish_shizuku.dex` на Android 14+, и `0755` для `.so`), исключая сбой `EACCES` в `EnvInstaller.updateManagedLayers()`, который ранее обрывал распаковку до запуска `TermuxShebangRewriter` (оставляя `#!/usr/bin/env python3` в `agy-daemon`). `TermuxShebangRewriter` также переписывает `#!/bin/sh` в `#!/system/bin/sh`.
- **Встроенный IDE-бэкенд (`IdeWorkspaceHandler` + `AndroidBridge.ideInvoke` + `LoopbackSidecarProxy`):** Добавлен `com.agy.gateway.handlers.IdeWorkspaceHandler` (подключен в `GatewayDispatcher` по команде `"ide"` и в асинхронный токен-защищенный `AndroidBridge.ideInvoke` с доставкой ответов через `MainActivity.deliverIdeResponseToJs`) для дерева файлов, атомарного чтения/записи, поиска по воркспейсу, Git Diff/Stage/Commit/Log и управления жизненным циклом нативного **Full VS Code (`code-server`)** (`codeserver_status`, `codeserver_start`, `codeserver_restart`, `codeserver_stop`, `codeserver_install`) через `$PREFIX/bin/agy-code-server` со строгой проверкой канонических путей. В `LoopbackSidecarProxy` добавлено снятие `Content-Length` (для корректной потоковой выдачи прозрачно распакованных gzip-бандлов `code-server`) и `X-Frame-Options` на loopback-портах.
- **Нативная поддержка Marketplace CLI-плагинов (`ShellBridgeInstaller` `BRIDGE_FORMAT = 11` + `agy-plugin-exec`):** Все Bionic-мосты в `ShellBridgeInstaller` сохраняют уже заданный существующий `SSL_CERT_FILE` (не затирая временный прокси-CA `agy-plugin-cli-ca-*.pem` из `plugin-cli`), добавлен выделенный Python-мост `runtime/bin/agy-plugin-exec`, а `EnvInstallScheduler` и `CoreServerService` вызывают идемпотентный `agy-plugin-exec repair --quiet` для автоматического перевода лаунчеров плагинов (`gdrive`, `gdocs`, `gslides` и др.) на `#!/system/bin/sh` + `libloader.so` / loopback Bionic DNS proxy без изменения SHA-256 эталонных бинарников.
