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

## Новая живая контрольная точка — ПК включён, 2026-11-22 13:03 UTC

- Cloudflare Tunnel `ktk-qwen125b-friend-pc` снова `healthy`. Владелец разрешил продолжить установку на ПК. Через штатный `update_apply(version=0.18.41)` в 12:41 UTC получено `accepted`, затем updater receipt `updated` от **12:42:08 UTC**. Свежий `admin_status` в **13:03:37 UTC** подтверждает **Windows KTK 0.18.41** и готовый MCP. Перед применением сверены GitHub tag/asset digest `ae67e28521c33f32e98d459784f99c2a2a7f8b2e5fdf42eab2e416ab837279a4` и Worker v41; проверка SHA-256 при штатной установке обязательна, локальная независимая загрузка ZIP не выполнялась.
- После обновления три KTK-службы `KTKQwenMCP`, `KTKQwenTunnel`, `KTKQwenUpdater` наблюдались в `Running/Automatic`. Windows rollback для следующего решения: прежняя подтверждённая `0.18.40`, Git commit `b075b269847f090f25a803b5983a537d74380877`; самовольного отката не было.
- Обновление автоматически повторно запустило существующее разрешённое user job: SYSTEM snapshot от 12:42:06 UTC показал `Running`, `strata_installing_terminal`. Затем владелец прислал точное одноразовое подтверждение `repair`, и вызов `local_ai_repair` вернул `queued`, job ID `33e64e78fa74073dadeb2e787bf46c09`. Сразу после этого user task был `Running`.
- **Последний свежий `local_ai_install_status` (13:03 UTC):** `task_state=Ready`, `job_status=not_running`, `installation_status=not_started`, `phase=unknown`, `task_last_result=null`. Это **не означает доказанного отсутствия Strata/модели**: служебное чтение пользовательского отчёта пока ненадёжно (PR #104), а SYSTEM snapshot диагностик фиксировал более раннее состояние. Подтверждения `files_prepared_no_inference`, проверенных 77 ГБ, CUDA/inference или готового model pack **нет**. Не ставить новую 77-ГБ задачу по одному `not_started`.
- Read-only аппаратные данные: Windows display metadata — RTX 3090 Ti, но `nvidia-smi` возвращает nonzero и CUDA не протестирована. Свободно на NVMe около 291 ГБ (`C:`) и 1.83 ТБ (`D:`). Предыдущие pending reboot markers остаются; без решения владельца Windows не перезагружать.
- Ручной контроллер `load/generate/unload` в production **не установлен**: PR #88 draft, GitHub `mergeable_state=dirty`; локальный чат и доступ с телефона также не готовы. Не представлять download/pack как запуск модели в VRAM.

## ПК друга ALEX/Саша: история до включения (ниже устаревшая контрольная точка)

- До отключения ПК последний проверенный KTK installer `0.18.40`, update receipt `updated` в 2026-11-21 21:34:31 UTC; три службы `KTKQwenMCP`, `KTKQwenTunnel`, `KTKQwenUpdater` были Running/Automatic. Текущая Windows-версия после отключения НЕ подтверждена.
- Cloudflare Tunnel `ktk-qwen125b-friend-pc` API показывает `down`, последняя потеря соединений 2026-11-22 01:39:32 UTC. Владелец подтвердил, что ПК сейчас выключен. Запросы Qwen MCP возвращают `Internal error (-32603)`.
- Последняя user-task установка Strata/SC117: `strata_command_failed` (исторический SYSTEM snapshot), `task_state=Ready`, `job_status=not_running`, `installation_status=not_started`, actual user-scope shards неизвестны. Это не доказательство отсутствия модели или потери ранее скачанных частей.
- Требуются Strata v0.2.17 и модель SC117 IQ3_XXS (~76,966,598,276 байт). Статус CUDA/inference неизвестен; модель не запускали. Системная отметка `pending_reboot=true` не доказывает причину сбоя, перезагрузку удалённо не выполнять.

## Что осталось сделать после обновления 0.18.41

1. **Разобраться с фактическим результатом user job** `33e64e78fa74073dadeb2e787bf46c09` и с отсутствием видимого пользовательского `status.json`/`result.json` в MCP. Нельзя объявить установку завершённой или удалять/перекачивать shards на основании `not_started`. Диагностический исправляющий PR #104 (`LocalAI` JS→PowerShell path и read-only GUI report) прошёл локальные 265/265 тестов, Windows CI 6/6 и Edge; ещё не слит/выложен, нужен отдельный контролируемый релиз после решения владельца.
2. После подтверждённой user-scope подготовки `Strata 0.2.17`, SC117 weights и native pack провести **реальный CUDA/inference-тест** на RTX 3090 Ti, удостовериться в ответе и штатной остановке runtime. `nvidia-smi` в LocalService не является достаточным тестом.
3. Довести и проверить чужой WIP PR #88 (ручной контроллер) отдельным исполнителем по поручению владельца; конфликт с `main` не перезаписывать. Затем минимальная локальная панель с ручными `load/generate/unload`, без autoload и без внешнего доступа по умолчанию.
4. Перед любой следующей выкладкой проверить заново `main`, Worker deployment, 7 bindings и установленную Windows версию, выпустить новый номер и зафиксировать rollback. PR #105 (bounded Strata stage error codes) также остаётся source-only, без изменения установленной `.41`.

## Границы

Нет Windows reboot, удаления shards, остановки игр/чужих процессов, изменения секретов/ACL или запуска модели. Подготовка релиза и успешный GitHub CI не равны живой CUDA-приёмке. На ПК в этой сессии **выполнено штатное обновление 0.18.41 и поставлено одобренное user repair-задание**, но успешная подготовка Strata/модели **не доказана**.

## Следующая автономная задача: диагностика Strata и актуальный чек-лист (черновик)

- От `main` `221425cef9a3401883d9455efd3c384b39958bb0` создана отдельная ветка `feature/strata-stage-errors-checklist-01842`. Это **код-кандидат, не релиз и не изменение на Windows/Cloudflare**. Ветка не затрагивает чужой PR #88 и независима от нашего чернового PR #104 (read-only GUI report).
- В `src/windows/strata-installer.mjs` четыре subprocess теперь возвращают раздельные ограниченные коды: `strata_terminal_install_failed`, `strata_version_query_failed`, `strata_cuda_engine_update_failed`, `strata_engine_inventory_query_failed`. Ранее любой из них возвращал `strata_command_failed`, что не позволяло локализовать этап. Vendor stderr, пути, environment и токены не возвращаются; существующие проверки подписи, SHA-256, GPU engine inventory, владельца установки и cleanup сохранены.
- В `src/windows/strata-installer.test.mjs` добавлены негативные тесты для каждого этапа: брошенное исключение и ненулевой exit code, проверка отсутствия утечки приватного вывода и удаления только новой KTK-папки. В `docs/QWEN_AFTER_INSTALL_CHECKLIST.md` исторический статус `.28/.29` отделён от подтверждённого `.40/.41`, описан безопасный порядок включения ПК.
- Локальная проверка кандидатной ветки: `npm test` **265/265 PASS**, `npm run check` PASS, `npm run build` — Wrangler `--dry-run` PASS (без публикации), `git diff --check` PASS. Добавлен сквозной mock-тест сохранения новых кодов в user job status/result без вывода vendor stderr. Живую Windows/GPU/Strata проверить невозможно, пока ПК выключен.
- Выпущенная Windows KTK `0.18.41` теперь подтверждённо установлена на ПК, Worker v41; откаты выше. Windows CI PR #105: **6/6 SUCCESS** (run 45022629738), Edge OAuth checks SUCCESS (run 45022629792). Перед слиянием ревью, сверка актуального `main` и решение владельца о новом релизе. **Новые коды не могут объяснить старый `strata_command_failed` задним числом**.
