# HANDOFF — 23.11.2026, защищённый iPhone-транспорт, PR #145

**Последняя подтверждённая рабочая основа:** GitHub main `eecef8f2c1c4f47db359acde4afbcd71ad3cf1e1`, PR #144 merged 2026-11-23 19:13:30Z. Windows CI PR #144 6/6 SUCCESS и Edge SUCCESS. ALEX KTK 0.18.64 MCP ready (read-only admin_status в 19:18:39Z). Модель и установленные службы не менялись, статус загрузки GPU сейчас достоверно неизвестен по `model_status`; никакая новая CUDA-попытка не запускалась.

**Текущая исходная ветка:** `gpt/qwen-mobile-secure-transport`, draft PR #145 (НЕ сливать, пока не завершена интеграция). Отдельная, не трогающая MCP 8765 или LocalService реализация: `src/cloudflare/mobile-chat-worker.mjs` проверяет Access JWT RS256/JWKS, issuer/AUD/email/expiry и подписывает фиксированные разрешённые запросы HMAC; `src/windows/mobile-chat-origin.mjs` отвечает только на `127.0.0.1:18767` и проверяет HMAC/time/nonce с защитой от повтора, работает с ручным lifecycle и не стартует GPU. `src/windows/local-chat-ui.mjs` умеет явно маркированный Access-клиент без раскрытия локального bearer. Тесты: `src/cloudflare/mobile-chat-worker.test.mjs`, `src/windows/mobile-chat-origin.test.mjs`, обновлён `src/windows/local-chat-mobile.test.mjs`; Windows workflow включает новые тесты. Также см. `docs/MOBILE_ACCESS_INTEGRATION.md`.

**Проверки:** GitHub Edge OAuth checks и Windows проверяли ранние коммиты PR #145; перед слиянием получить и проверить CI на АКТУАЛЬНОМ head, а не старые зелёные результаты. Реальные браузер iPhone, Windows mobile origin, Cloudflare Access и VPC ещё не проверены.

**Следующий этап:** реализовать безопасный запуск mobile origin в проверенном неэскалированном original-user процессе без автозапуска модели; продумать ACL, подпись команд и ротацию separate HMAC key. Затем отдельный Cloudflare Worker + Access policy owner-only для workers.dev и отдельный VPC Service только 127.0.0.1:18767. Исходный v63 MCP Worker и 0.18.64 KTK не менять без разрешения. Готовить изоляцию и тесты в PR; изменения рабочих прав Access, Cloudflare deployment, Windows install/update и GPU запуск требуют отдельного согласия владельца.

**История, риск, откат:** история чатов сейчас только в localStorage Safari, без синхронизации. JWT revocation требует Access enforcement, одна лишь подпись не даёт мгновенного отзыва. PR #145 source-only: можно закрыть без изменения установленной системы. Текущий Cloudflare MCP Worker v63 `1842f7f0-2d8b-446d-ba65-e59fd4275a06`, откат Worker v62 `441cdf85-9dfa-4778-a7f2-4fa561da507a`; ALEX .64, предыдущая .61 без проверенного автоматического downgrade.

---

# HANDOFF — мобильная панель Qwen 125B

**Задача:** отдельная панель в браузере iPhone для обычной переписки с Qwen на ALEX, с чатами, историей и кнопками загрузки/выгрузки. На ПК нужен лишь вычислительный процесс, **не отдельный чат**.

**Источник:** GitHub `vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs`, ветка `gpt/qwen-mobile-first-panel`, PR **#144**, исходная версия `main=347d58845c431272f85968116fcc01fadd11497c`. Не брать неизвестные локальные копии за источник.

**Реализовано в коде:** `src/windows/local-chat-ui.mjs` — мобильная адаптивная оболочка, несколько чатов, новый/переименовать/удалить, история в localStorage данного устройства (без синхронизации), хранение Bearer только в sessionStorage, полный ответ модели без DOM/HTML-вставок и UI-обрезки, сохранённые явные Load/Unload. `src/windows/local-chat.mjs` — только статические PWA manifest+SVG и CSP manifest/img self. `src/windows/local-chat-mobile.test.mjs` — выполнение реального браузерного скрипта в замкнутом mock DOM; Windows workflow запускает тест. Без сторонних фронтенд-зависимостей.

**Проверено на исходной ветке (не на ALEX/iPhone):** Windows CI run `45245749539` **6/6 SUCCESS**, Edge CI `45245749494` SUCCESS; в том числе поведенческий тест истории, генерации, XSS-safe отображения и явного запуска модели. Перед слиянием повторно сверить PR head и `main`. Указанные CI относятся к последнему коду до данного документа; создание этой записки не меняет исполняемый код.

**Текущая рабочая установка:** ALEX KTK `0.18.64`, MCP ready; Cloudflare Worker v63 `1842f7f0-2d8b-446d-ba65-e59fd4275a06` deployment `9fb95461-f9f5-44b9-a92c-b2a46c291021`, 100%; rollback Worker v62 `441cdf85-9dfa-4778-a7f2-4fa561da507a`, Windows предыдущая `0.18.61` (боевой downgrade не проверялся). Qwen ранее подтвердила 2/2 CUDA-цикла на .59; полная работа нового UI и мобильной сети не подтверждена. **Никакой новый пакет, Cloudflare/Windows release, секреты, права или GPU не менялись.**

**Не завершено (не выдавать за работающую панель на iPhone):**
1. Создать защищённый HTTPS-маршрут для iPhone. Существующий KTK Cloudflare Worker/Origin обслуживает OAuth MCP на 8765; локальный чат строго `127.0.0.1:18766`, текущий per-run 32-byte bearer и Host/Origin ACL. НЕЛЬЗЯ открывать raw localhost или делать прокси к GPU без Access/owner auth. В текущем Cloudflare account обнаружено одно существующее Access приложение для ATHL и **нет управляемых DNS-зон**; это не готовая конфигурация доступа Qwen.
2. Разработать доверенный транспорт Worker/Cloudflare Access → original-user non-elevated chat process, с изоляцией сессий и CSRF, без ослабления MCP HMAC/device attestation. Не запускать GPU по факту статуса/логина. Любое изменение прав доступа или политик Cloudflare требует отдельного конкретного согласия владельца.
3. Предусмотреть запуск только лёгкого backend-процесса в пользовательском сеансе без GUI и без автозагрузки модели, защищённую выдачу/ротацию токена владельцу на телефон, историю между сессиями (если будет нужна) и закрытие доступа.
4. После отдельной версии, Windows/Edge CI и разрешённой выкладки провести реальный Safari iPhone QA: защищённый вход, создание чата, загрузка, длинный ответ, выгрузка, повторный вход; настоящий GPU тест только после отдельного owner confirmation.

**Ограничения:** не трогать 77 ГБ весов, драйверы, параметры RAM/VRAM безопасности, существующие KTK службы/состояние до авторизованной установки. Публикация этого PR не является развёрнутой мобильной панелью.
