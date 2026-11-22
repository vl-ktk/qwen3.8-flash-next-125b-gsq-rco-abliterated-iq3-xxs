# HANDOFF — KTK Qwen Windows Local AI — 2026-11-22

## Источник и проверенная версия

- Источник кода: GitHub `vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs`, `main`. Последний кодовый коммит для релиза 0.18.41: `68ce365b05625a7aabdd65b2c94d855628e6d2bd` (PR #103). Данный HANDOFF — отдельное обновление документации.
- GitHub prerelease `ktk-update-v0.18.41` опубликован. `KTK-Update-0.18.41.zip`: 61,663,320 байт, GitHub asset digest SHA-256 `ae67e28521c33f32e98d459784f99c2a2a7f8b2e5fdf42eab2e416ab837279a4`. Соседний `.sha256`-файл опубликован. Проверены через GitHub API коммит релиза и статусы `Publish verified Windows update release` (run 44953880025) и `Edge OAuth checks` (run 44953879950): оба SUCCESS. Независимый локальный hash скачанного ZIP в этой сессии НЕ вычислялся.
- Кодовый откат до 0.18.40: коммит `b075b269847f090f25a803b5983a537d74380877` (PR #102); предыдущее описание версии 0.18.40 находится в истории HANDOFF.

## Фактически опубликовано без Windows ПК

- 2026-11-22 по разрешению владельца добавлен **только** релиз `0.18.41` в `QWEN_UPDATE_RELEASES_JSON` Cloudflare Worker `qwen125b-mcp`, с точным GitHub ZIP URL и SHA-256 выше.
- Активен Cloudflare Worker **v41**, version ID `85650c92-54e5-43b1-957f-454068026e88`, deployment ID `5b8056bd-0a58-40f1-a716-73db46ab977a`, 100% трафика. В рабочем каталоге теперь 21 разрешённая версия, исходные 20 сохранены; все 7 binding names/types, включая три secret_text, остались на месте. Секреты не выводились и не изменялись.
- **Откат Worker:** v40, version ID `0c3a359a-823a-4cdd-b585-fe0c081e6aaf`, предыдущий deployment ID `e7440c53-8125-424f-acba-23fa52f9718f`. При откате создать новый deployment ровно на v40 после проверки текущего активного ID; не применять без необходимости. Старые 20 версий были в каталоге v40.
- Это изменение Cloudflare-каталога **не устанавливает** версию на Windows и не запускает скачивание модели.

## ПК друга ALEX/Саша: последнее достоверное состояние

- До отключения ПК последний проверенный KTK installer `0.18.40`, update receipt `updated` в 2026-11-21 21:34:31 UTC; три службы `KTKQwenMCP`, `KTKQwenTunnel`, `KTKQwenUpdater` были Running/Automatic. Текущая Windows-версия после отключения НЕ подтверждена.
- Cloudflare Tunnel `ktk-qwen125b-friend-pc` API показывает `down`, последняя потеря соединений 2026-11-22 01:39:32 UTC. Владелец подтвердил, что ПК сейчас выключен. Запросы Qwen MCP возвращают `Internal error (-32603)`.
- Последняя user-task установка Strata/SC117: `strata_command_failed` (исторический SYSTEM snapshot), `task_state=Ready`, `job_status=not_running`, `installation_status=not_started`, actual user-scope shards неизвестны. Это не доказательство отсутствия модели или потери ранее скачанных частей.
- Требуются Strata v0.2.17 и модель SC117 IQ3_XXS (~76,966,598,276 байт). Статус CUDA/inference неизвестен; модель не запускали. Системная отметка `pending_reboot=true` не доказывает причину сбоя, перезагрузку удалённо не выполнять.

## Что осталось сделать

1. Дождаться включения и штатного подключения ПК: Cloudflare Tunnel `healthy`, затем прочитать `admin_status`, `update_status`, `local_ai_install_status`, `pc_install_diagnostics` и зафиксировать текущую установленную Windows-версию.
2. Только если ПК по-прежнему на `0.18.40` и после перепроверки свежего Cloudflare каталога/версий использовать штатный HMAC-approved `update_apply(version=0.18.41)`; его проверка sha должна быть успешной. Проверить installer receipt, службы и новую версию. Не запускать вручную неподтверждённый unsigned Setup.exe.
3. Запросить новый read-only `local_ai_install_prepare(operation=repair)`, дождаться свежей owner-chat confirmation для его `plan_id` в пределах 300 секунд, вызвать только фиксированный `local_ai_repair`. Старую confirmation не использовать. Проверить реальный user-scope результат; сохранять проверенные shards и не запускать GPU/model load.
4. После Strata/weights/pack и отдельной живой Windows/GPU acceptance переходить к stage 4: ручные кнопки load/unload и локальная панель. Черновик PR #88 открыт, не считать его слитым/выложенным или автоматически брать чужую работу.
5. Перед любой следующей выкладкой проверить заново `main`, Worker deployment, 7 bindings и установленную Windows версию; обновить HANDOFF с новыми id и откатом.

## Границы

Нет Windows reboot, удаления shards, остановки игр/чужих процессов, изменения секретов/ACL или запуска модели. Подготовка релиза и успешный GitHub CI не равны живой CUDA-приёмке. Работы на ПК в этой сессии не производились.

## Следующая автономная задача: диагностика Strata и актуальный чек-лист (черновик)

- От `main` `221425cef9a3401883d9455efd3c384b39958bb0` создана отдельная ветка `feature/strata-stage-errors-checklist-01842`. Это **код-кандидат, не релиз и не изменение на Windows/Cloudflare**. Ветка не затрагивает чужой PR #88 и независима от нашего чернового PR #104 (read-only GUI report).
- В `src/windows/strata-installer.mjs` четыре subprocess теперь возвращают раздельные ограниченные коды: `strata_terminal_install_failed`, `strata_version_query_failed`, `strata_cuda_engine_update_failed`, `strata_engine_inventory_query_failed`. Ранее любой из них возвращал `strata_command_failed`, что не позволяло локализовать этап. Vendor stderr, пути, environment и токены не возвращаются; существующие проверки подписи, SHA-256, GPU engine inventory, владельца установки и cleanup сохранены.
- В `src/windows/strata-installer.test.mjs` добавлены негативные тесты для каждого этапа: брошенное исключение и ненулевой exit code, проверка отсутствия утечки приватного вывода и удаления только новой KTK-папки. В `docs/QWEN_AFTER_INSTALL_CHECKLIST.md` исторический статус `.28/.29` отделён от подтверждённого `.40/.41`, описан безопасный порядок включения ПК.
- Локальная проверка кандидатной ветки: `npm test` **265/265 PASS**, `npm run check` PASS, `npm run build` — Wrangler `--dry-run` PASS (без публикации), `git diff --check` PASS. Добавлен сквозной mock-тест сохранения новых кодов в user job status/result без вывода vendor stderr. Живую Windows/GPU/Strata проверить невозможно, пока ПК выключен.
- Выпущенная Windows KTK по-прежнему `0.18.41` в GitHub (на ПК последняя подтверждённая `.40`), Worker v41; откаты выше. Перед слиянием ревью, повторный Windows CI, сверка актуального `main` и решение владельца о новом релизе. После включения ПК сначала установить `.41`, затем тестировать пользовательский `repair`; **новые коды не могут объяснить старый `strata_command_failed` задним числом**.
