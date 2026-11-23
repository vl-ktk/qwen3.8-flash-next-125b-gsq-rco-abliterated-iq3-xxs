# HANDOFF — Qwen 125B, мобильная панель iPhone
Дата: 23.11.2026, Europe/Kyiv.

## Где исходник и как продолжать
- Канонический исходник: GitHub `vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs`.
- Рабочая ветка: `gpt/qwen-mobile-secure-transport`, **draft PR #145**, без слияния в `main`.
- Рабочая основа `main`: `eecef8f2c1c4f47db359acde4afbcd71ad3cf1e1` (PR #144).
- Перед любой правкой читай актуальные HEAD + этот HANDOFF. При изменении ветки не затирай чужие коммиты.
- Архитектура/разрешения: `docs/MOBILE_ACCESS_INTEGRATION.md`.

## Реализовано, исключительно source-only
- iPhone PWA: чаты, localStorage-история, длинные ответы, явные Load/Unload.
- `src/cloudflare/mobile-chat-worker.mjs`: deny-by-default Access JWT+JWKS, привязка email/AUD/issuer, фиксированные маршруты, подпись HMAC для VPC origin. **Не развернут**.
- `src/windows/mobile-chat-origin.mjs`: отдельный защищённый сервер `127.0.0.1:18767`, HMAC+anti-replay, без автоматической загрузки модели.
- `src/windows/mobile-panel/launcher.mjs`: оригинальный интерактивный Windows medium-integrity user, проверка DACL, строгий путь ключа. `scripts/Provision-KTKMobileKey.ps1`: read-only по умолчанию; `-Create` только вручную, ACL до записи, без вывода секрета.
- Мобильный код добавлен в **тестовый** ZIP Windows: `runtime/mobile-chat-origin.mjs`, `runtime/mobile-panel/launcher.mjs`, `Provision-KTKMobileKey.ps1`. Тесты ожидают 77 файлов ZIP, 75 записей MANIFEST. Путь импорта launcher сохранён. Содержимое архива хешируется, никакого ключа в нём нет.
- `config/wrangler-mobile.example.json` закрыт по умолчанию: `workers_dev:false`, `preview_urls:false`, без VPC и секретов. **Не развернут**.

## Проверено
- Code HEAD `5e32a0094541c974148141f23643c055b2f93f87`:
  - Windows CI `45255440962`: **6/6 SUCCESS**; включая собранный ZIP, offline импорт вложенного launcher и парсинг PowerShell.
  - Edge CI `45255440972`: **SUCCESS**.
- Более поздние коммиты документации/HANDOFF требуют собственной проверки актуального HEAD.
- Read-only ALEX MCP 23.11.2026 20:02 UTC: KTK `0.18.64`, служба running, MCP ready. Состояние загрузки GPU не подтверждено.
- Cloudflare до работ: старый MCP Worker v63, Qwen Tunnel healthy; отдельные Qwen mobile Worker и Access app не создавались.

## Что осталось
1. Перед разрешённой установкой оформить **новую версию** пакета выше `0.18.64` и полноценный безопасный original-user mobile startup; тестовый ZIP с полем версии `0.18.64` нельзя выдавать за новую боевую версию.
2. Проверить создание и права ключа на настоящем ALEX; обеспечить секретный канал установки того же ключа в **отдельный** Cloudflare Worker с ротацией и отзывом. Не писать секреты в Git, CI, чат или логи.
3. Создать только после отдельного согласия владельца Access owner-only + новый VPC Service для порта `18767` + отдельный Worker, не меняя MCP `8765`.
4. Реальный Safari iPhone end-to-end: авторизация, создание чата, явные load/generate/unload, история, длинный ответ, отказ без Access. GPU-приёмка отдельно согласуется.

## Версия и откат
- **Ничего не выкладывали.** Production ALEX остаётся KTK `0.18.64`. Для исходников PR #145 откат = закрыть draft без слияния; рабочий `main` остаётся `eecef8f2...`.
- Последний записанный Cloudflare MCP Worker v63 `1842f7f0-2d8b-446d-ba65-e59fd4275a06`; предыдущая v62 `441cdf85-9dfa-4778-a7f2-4fa561da507a`. На Cloudflare ничего не выкладывали.
- Не запускать GPU/службы и не менять live Access, Worker, секреты или Windows без отдельного конкретного разрешения.
