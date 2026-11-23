# Qwen 125B — отдельный защищённый доступ с iPhone (этап 2)

## Проверенная исходная точка

- GitHub `main=eecef8f2c1c4f47db359acde4afbcd71ad3cf1e1` после слияния PR #144.
- ALEX: установлен KTK 0.18.64, MCP ready. В Cloudflare работает **старый MCP Worker v63**, не мобильная панель. Источник состояния: `HANDOFF.md` и read-only admin_status 2026-11-23 19:18 UTC.
- В PR #144 добавлен интерфейс iPhone, **но только локальный**. 127.0.0.1:18766 + per-run Bearer в URL-фрагменте локального браузера.
- Страница на iPhone пока не опубликована, реальный Safari не проверен.

## Защищённый транспорт (PR #145, исходный код; ещё не выкладывать)

`src/cloudflare/mobile-chat-worker.mjs` — **отдельный** Cloudflare Worker, не `qwen125b-mcp`:

1. Без `QWEN_MOBILE_TEAM_DOMAIN`, `QWEN_MOBILE_AUD`, `QWEN_MOBILE_OWNER_EMAIL`, `QWEN_MOBILE_SHARED_KEY` и VPC binding `QWEN_MOBILE_ORIGIN` возвращает 503.
2. Валидирует Access JWT из `Cf-Access-Jwt-Assertion`: RS256/JWKS по **фиксированному** team domain, issuer, audience, email владельца, iat/nbf/exp; отсутствие/ошибка JWT → 401. Access-политика также должна быть включена на самом Worker.
3. Допускает только пять статических маршрутов, `GET /api/status`, `POST /api/load|unload|generate`. Проверяет Origin для POST и не допускает внешний Origin. Не пропускает клиентские cookie, JWT, bearer или произвольные заголовки к Windows.
4. До VPC origin подписывает путь, метод, SHA256 тела, timestamp и одноразовый nonce **отдельным** HMAC-SHA256. Запрос ограничен 131072 байтами, без публичного проксирования других портов.

`src/windows/mobile-chat-origin.mjs` — только **непривилегированный процесс исходного пользователя Windows**. Слушает `127.0.0.1:18767`, проверяет отдельную HMAC-подпись и anti-replay; передаёт разрешённые команды существующему объекту `lifecycle`. **Не включает модель при старте** и не зависит от MCP 8765 / Updater 18765. Подключения браузера напрямую без HMAC отвергает.

`src/windows/local-chat-ui.mjs`: флаг `meta[name=qwen-remote-mode]`, который добавляет исключительно Edge Worker после Access-проверки. В Access-режиме клиент пользуется только same-origin API, без локального bearer. В обычном локальном режиме прежний bearer обязателен.

## Критически недостающая интеграция

- **Исходник запуска добавлен**, но НЕ установлен: `src/windows/mobile-panel/launcher.mjs` проверяет Win32/x64, интерактивную medium-integrity учётную запись по SID, фиксированный путь ключа `%LOCALAPPDATA%\\KTK\\LocalAI\\mobile-origin.key`, запрещает символические ссылки в KTK/LocalAI и не стартует модель. При завершении пытается явно выгрузить собственную модель. Тест `src/windows/mobile-panel-launcher.test.mjs` с подставными файловой системой и engine; это НЕ реальный Windows-тест запуска.\n- **Остаётся обязательно:** отдельная версия Windows-пакета с включённым launcher, нативное подтверждение ACL файла ключа на ALEX (исходник launcher теперь проверяет владельца, отсутствие наследования и список разрешённых SID через read-only PowerShell), подписанный механизм первоначального запуска и перезапуска в исходной НЕэскалированной учётной записи ALEX, ротация ключа и реальная Windows-проверка. Пока ACL-проверка не выполнена на ALEX и пакет не установлен, запуск из исходников не считать защищённым продакшеном.
- Настроить **новый**, отдельный Workers VPC Service только на 127.0.0.1:18767 и привязать к отдельному Worker. Не менять существующий VPC Service MCP 8765.
- Создать и проверить Access-приложение для нового Worker с allowlist владельца; отдельно обеспечить `workers.dev` prod URL (собственная DNS-зона необязательна). Защитить **все** маршруты/preview, выключить открытые previews.
- 32-байтный ключ генерировать при разрешённой настройке, хранить как Worker secret и отдельно защищённым от других пользователей файлом в original-user Windows. Не печатать, не сохранять в Git, не переиспользовать MCP gateway key.
- Проверить запущенные Windows-службы/туннель и Cloudflare VPC read-only перед выкладкой. **Изменение Access-политик/прав, Worker deployment, Windows package/update и GPU-приёмка требуют отдельного согласия владельца.**
- Провести live QA из Safari: Access sign-in, модель unloaded, явные load/generate/unload, длинный ответ, отказ при неправильном JWT, повторный вход, отсутствие утечки токенов. Пользовательская история сейчас только в localStorage Safari.

## Продолжение: безопасное создание ключа и изолированная конфигурация

- Добавлен **только исходник** `scripts/Provision-KTKMobileKey.ps1`. По умолчанию режим чтения `-CheckOnly`, отсутствие ключа сообщает только `KTK_MOBILE_KEY_ABSENT`; `-Create` создаёт новый ключ исключительно при отдельном явном запуске в исходной интерактивной учётной записи Windows с medium integrity. Предыдущий ключ никогда не перезаписывается; шифрографическая случайность ОС, ACL до записи содержимого, запрет наследования/посторонних разрешающих ACE и проверки после создания. Скрипт **не** передаёт ключ в Cloudflare и **не** выводит ключ в stdout.
- В Windows CI добавлен синтаксический разбор скрипта через PowerShell 5.1; реальная проверка создания ключа в оригинальном контексте ALEX **не выполнялась**.
- Добавлен `config/wrangler-mobile.example.json`: **workers_dev:false, preview_urls:false, без VPC, Access-параметров и secret**. Публикация такого шаблона не создаёт доступный мобильный сайт. Тест `src/cloudflare/mobile-config.test.mjs` проверяет его закрытое состояние.
- В Cloudflare 23 ноября read-only API подтвердил: `ktk-qwen125b-friend-pc` имеет статус **healthy**; в списке Worker `qwen125b-mcp` есть, `qwen125b-mobile` отсутствует; Access-приложение для Qwen отсутствует (в списке только **ATHL Private Prelaunch**). Наличие отдельного мобильного VPC Service не проверено. Ни одной конфигурации не меняли.
- **Недостающая связка ключей:** безопасно доставить одни и те же 32 байта из ACL-защищённого файла original-user в **новый** Cloudflare Worker secret, без ручного копирования в логи/чат. Должен быть отдельный подтверждённый владельцем provision/rotation workflow с проверкой ACL на ALEX. До решения этой задачи не развертывать.
- Во всех случаях ключ не должен попадать в Git/issue/CI artefacts, а Worker v63 и KTK 0.18.64 должны оставаться неизменными.

## Этап: исходники мобильного сервера в проверяемом Windows ZIP

- `src/packaging/windows-package.mjs` включает **четыре** файла мобильного слоя: `runtime/mobile-chat-origin.mjs`, `runtime/mobile-panel/launcher.mjs`, `Provision-KTKMobileKey.ps1`, `Start-KTKMobileChat.cmd`. Запускатель вручную вызывает только фиксированный Node/launcher из проверенного архива, не регистрирует службу, не создаёт ключ, не запускает GPU. Перед прослушиванием локального порта проверяются оригинальный непривилегированный пользователь Windows и защищённый ключ; без проверенного ключа запуск отклоняется. Относительные импорты сохранены.
- Все новые файлы входят в существующие `MANIFEST.json` и `SHA256SUMS.txt`, а тест сборки проверяет идентичные хеши двух независимых сборок, количество 78 файлов ZIP / 76 файлов манифеста и отсутствие файлов с секретами. Экспорты исходников не включают токен и не инициируют загрузку модели.
- Windows workflow дополнен **offline** проверкой импортируемости `runtime/mobile-panel/launcher.mjs` из распакованного staged-кандидата и синтаксиса скрипта provisioning; ни listener, ни GPU, ни рабочие службы ALEX там не запускаются.
- Подготовлен следующий **отдельно пронумерованный тестовый кандидат `0.18.65`**: обновлены `windows-package.lock.json`, Inno Setup, Windows CI, строгие allowlist версий в `Apply-KTKUnifiedRelease.ps1`, `Sync-KTKUserRunner.ps1`, `Assert-KTKStaged.ps1` и однократная задача `KTKQwenUpdaterUpgradeOnce065`. Старые записи `0.18.64` не удалены. Дополнительный `mobile-candidate-version.test.mjs` проверяет согласованность номера и отсутствие автозапуска. **Версия 0.18.65 в GitHub CI не равна установленной версии ALEX, production-публикации и разрешению на запуск мобильного сервера.**
- Сам установщик не регистрирует mobile origin, не создаёт ключ, не меняет Windows задачи или Cloudflare: появление файлов в ZIP **не равно** появлению удалённого чата на iPhone.

## Проверки и ограничения

- Исходники PR #145 снабжены unit tests `src/cloudflare/mobile-chat-worker.test.mjs` и `src/windows/mobile-chat-origin.test.mjs`. Mobile UI тест расширен Access-режимом.
- GitHub CI должен подтвердить Windows/Edge. Даже успешный CI **не подтверждает подключение iPhone к ALEX**.
- Никакой API-key, JWT или личный email не находится в Git. Все значения конфигурации указаны только именами.
- Мобильная панель не установлена и не опубликована. Не менять живой MCP Worker v63 или установленный KTK 0.18.64 через этот PR.
- Источники документации Cloudflare: https://developers.cloudflare.com/workers/configuration/cloudflare-access/ , https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/ и https://developers.cloudflare.com/workers-vpc/configuration/vpc-services/ .

## Откат

Для PR #145 достаточно закрыть ветку: `main` остаётся `eecef8f2...` пока нет слияния. Текущий живой ALEX: установленная KTK 0.18.64; прежняя Windows 0.18.61 (автоснижение версии не тестировалось). MCP Worker v63 `1842f7f0-2d8b-446d-ba65-e59fd4275a06`, для отката Worker v62 `441cdf85-9dfa-4778-a7f2-4fa561da507a`. Боевое применение новых компонентов из этого документа отсутствует.
