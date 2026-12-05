## 06.12.2026 — .79 stale runtime recovery

- Live .78 installed 05.12 22:06:59 UTC, original-user sync 22:06:54, updater .78 22:07:05. GitHub release source 0d3e843dfc013a1947e912a9b9762f983317b206; ZIP SHA256 522d24807869f33d046cbf0e40eafdb2736a6d9010b0c467bd7188cc172200e8. Edge 394 pass / 5 skip / 0 fail, Windows 6/6, publish 3/3. Gateway deployed bb3098f2-064f-42f2-b628-d6eaf4ae5aeb (deployment 180e2e12-14b0-4430-b21c-c52724818831), previous v75 722669e3-5725-44e2-a916-01bdfd5a67a1. Mobile task start attempt 846e7027bac6e4ca7d3b1824c01ee146 succeeded, listener 18767 observed. Owner opened Safari and observed sc117_strata_command_failed on explicit load. Original-user diagnostics attempt b5c374e4245d6f2c514ed3264bb4d8b5 reported 22:18:59 UTC: runtime status stale/exit 6, serve plan and component verification pass, no new inference, old engine logs dated 03.12. No Strata processes observed. Latest admin request before .79 source edit failed internally, .78 is last confirmed installed.
- Upstream pinned Strata v0.2.17 terminal/strata_control/runtime.py: status returns stale/owner_host_lost/exit 6; profile-scoped cleanup verifies ownership and never stops running instances. Our command adapter discarded this JSON. Test commit d86b54aec903e3d5180391323312cdee529aa8d7; reproduced old actual command adapter RED; fix 7fda46a47d592164784dc579798ce63ba12e30fb narrowly accepts only exact stale status, checks pinned profile source, invokes fixed cleanup, requires fresh stopped state before config write/start. Eight mocked-subprocess scenarios GREEN executing extracted actual functions. Full CI pending. No model download, key change, new infrastructure or automatic load. Previous runtime engine failure reason remains unknown; live load/unload must still be accepted.
- Next: full PR CI, merge only after success and unchanged main; publish immutable .79, verify digest and catalog/rollback, verify live .78 and idle before authorized update; owner confirms mobile listener start if needed; Safari load, harmless answer, unload, reload. API integration remains deferred.

## 05.12.2026 — .78 candidate CI version assertions

- ALEX tunnel healthy, 4 connections since 21:25:31 UTC; Qwen MCP still refuses eligible linked account. Installed version remains last-recorded .76, no fresh service/model proof. Main d1e676dae3561d32eba7e29c8ca234c55123dcec. PR #172 head 4552ea8b1c19245aed71f2e064a748ffd94a42f2 versioned .78. Edge run 47224700931: 389 pass, 5 fail, 5 skip. Windows run 47224700927: 5/6 jobs passed. Failures due to stale .77 runner path assertion and six test regexes missing retained .77 in .78 allowlists. Correct those exact expectations; no production logic/security changes. Rerun CI before merge. No deployment, no changes to credentials or model.

## 04.12.2026 — продолжение после Codex: PR #172

- Main d1e676dae3561d32eba7e29c8ca234c55123dcec, PR #171 merged; Windows release .77 workflow 47222271309 succeeded all three jobs. Main Edge 47222271137 failed in local-ai-remote.test.mjs:249 at signed Stage 3 install (updater_unavailable). Catalog still ends at .76; no .77 installation confirmed. Last recorded ALEX .76, rollback .75, MCP Worker v75 722669e3-5725-44e2-a916-01bdfd5a67a1. Current ALEX read-only requests rejected: link_id must identify an eligible linked account.
- Identical local-ai-remote.mjs blob f6a67bbe09ce7251f23b5febe7db343249445237 in .76 and .77. Reproduced actual controller with injected monotonically ticking clock: two now() calls made job lifetime exceed 86400000ms, validation threw local_ai_job_invalid_or_expired before queue. Regression commit baad5727443d9da6ada26cd83f6aa4db0d003f07. Fix commit b9ed8f7bcc72d895de7cb1cb2052a5dbe2bd0b02 captures createdAt once. Executed extracted actual controller before/after: RED rejected/no queue, GREEN queued/exact lifetime/replay rejected. Full CI not yet observed. PR #172 branch fix/local-ai-job-clock-boundary. No deployment or model/key action.
- Next: verify full PR CI; version the fixed payload as a new release (do not replace immutable .77), confirm actual release digest, reconnect Qwen MCP and verify model unloaded/live versions before any rollout. After owner-authorized deployment verify listener, real Safari layout/response, unload/reload. Owner explicitly deferred AI Agent Engine API integration. No new infrastructure.

## Раскладка чата на iPhone — кандидат 0.18.77

- Владелец подтвердил ответ модели в Safari на ALEX 0.18.76. Скриншот показал, что подпись, рассуждение и текст ответа делили горизонтальную строку. Фактическая выгрузка и повторная загрузка в этом сеансе ещё не подтверждены.
- Кандидат выводит ответы одной колонкой. Блок рассуждений свёрнут по умолчанию, действия расположены под текстом, длинный код прокручивается внутри блока. Markdown форматируется по завершении ответа; исходный текст и копирование сохраняются. Токены обновляют существующий ответ и не сбрасывают раскрытое рассуждение. Настройки и загрузка модели остаются ручными. Изменён только интерфейс, без изменения истории, API, ключей и правил доступа.
- Проверены Chromium 320×670, 390×844, 768×1024 и 1280×800 с тестовыми данными. На 390 px ответ занял 358 px, длинный код не увеличивает ширину страницы. Проверка реального Safari после выкладки ещё предстоит. Для выкладки нужен отдельный допуск и ручная выгрузка модели, если она ещё работает; следующий выпуск оставляет установленную 0.18.76 для отката.

## Первый успешный запуск панели 0.18.76 — 03.12.2026

- Владелец подтвердил `start_listener`. Попытка `4994b53c35a420b4db83831073415177`: доверенная задача Windows завершилась с кодом 0 в 22:30:21 UTC и выдала связанную квитанцию в 22:30:23 UTC. Ключ проверен, `listener_state=start_requested`. Независимый read-only вызов после этого показал `loopback_listening` на 18767. User runner и resident updater 0.18.76; процессов Strata на этой проверке не было.
- Следующая приёмка требует авторизованного Safari владельца: ручная загрузка, реальный ответ, остановка генерации, история, выгрузка и повторный старт. Успешный запуск панели и открытый loopback-порт сами по себе не подтверждают GPU-генерацию или совпадение общего ключа на внешнем маршруте.

## Выкладка 0.18.76 на ALEX — 03.12.2026

- Владелец разрешил выкладку. PR #168 слит в main как `cf930c858adf9243b79582fd209ad8e0ac4cadbb`. Windows CI 47215474267 прошёл 6 из 6, Edge CI 47215475033 и workflow публикации 47216522184 успешны. ZIP и все 84 файла манифеста независимо проверены. SHA-256 ZIP `85063635ed6912cbb50c689d20055f9d4181379fd43f6644029d50c00a3fc07b`.
- В каталог добавлена .76, MCP Worker v75 `722669e3-5725-44e2-a916-01bdfd5a67a1`, deployment `f3bc8a8c-f965-46d4-8542-af7212789e78`, 33 записи. Хэши всех семи модулей, прочие привязки и runtime совпали. Откат каталога v74 `c855a81e-12aa-455a-874f-8e54f8046643`; mobile Worker v5 прежний.
- ALEX: `user_runner_synced` .76 22:25:41 UTC, `updated` 22:25:45 UTC, resident updater `upgraded` .76 22:25:51 UTC. Все три службы Running. Strata-процессы не обнаружены, порт панели 18767 закрыт в ожидании согласования запуска. Предыдущий установленный выпуск — .75. Следующая проверка: свежая квитанция `start_listener` и фактический порт, затем ручной запуск и ответ в Safari.

## Запуск панели после переключения задачи — 03.12.2026

- На установленной .75 подтверждённая попытка `cb0cca930f1e829555ad20021dce9e78` дошла до KTKQwenMobileSetup. Windows Task Scheduler зафиксировал выход 46 в окне попытки, порт 18767 закрыт. Это общий этап конфигурации или запуска, конкретное исключение .75 наружу не передаёт. Повторное согласование старого запуска это условие не исправит.
- Кандидат .76 читает и проверяет регистрацию через тот же Task Scheduler COM, что уже успешно перенёс её на ALEX. Имена principal и logon trigger сопоставляются по SID. Запуск использует проверенную существующую регистрацию. Стадии 48 и 49 отдельно указывают на проверку конфигурации или запрос запуска. Сохраняются проверка пакета, ACL ключа и отдельное согласие на запуск. Модель автоматически не запускается.
- Native fixture проверяет переключение под LocalSystem, возврат прежней регистрации и запуск новой задачи по запросу исходного интерактивного Limited-пользователя. После успешного CI нужен отдельный допуск на .76. Затем проверить квитанцию нового запуска и реальную генерацию Safari. Live ALEX .75, модель в неуспешной попытке не запускалась.

## Выкладка 0.18.75 на ALEX — 03.12.2026

- Владелец разрешил выкладку. PR #166 слит в `main` как `61e4811d6c9517517f89c520c5e8c1e5eedbf6a5`. Windows CI 47205669222 прошёл 6 из 6, Edge CI 47205669164 и workflow публикации 47206419817 успешны. Внешний ZIP и все 84 записи манифеста независимо проверены, SHA-256 внешнего ZIP `0ef83f197bf325fa02aa02f040367a2004f49f5704efa4b0ef2b8749f71cd6c0`.
- В каталог добавлена .75. MCP Worker v74 `c855a81e-12aa-455a-874f-8e54f8046643`, deployment `7a07eb98-c313-4e07-ba54-31ed05733120`, 32 записи. Все семь модулей совпали по SHA-256 с версией до изменения, остальные привязки и настройки runtime сохранены. Откат каталога v73 `b3075f49-0142-4c5d-aefa-c1d51b282ed6`. Mobile Worker v5 продолжает защищать маршрут через Access.
- На ALEX .75 установлена в 21:30:19 UTC. `user_runner_synced` .75 в 21:30:16 UTC, resident updater .75 `upgraded` в 21:30:24 UTC. Три службы Running, Strata-процессы не обнаружены. KTKQwenMobileSetup Ready, порт панели 18767 закрыт в ожидании отдельно подтверждённого `start_listener`. Предыдущий установленный выпуск для отката — .72.
- Следующий шаг — подтверждённый запуск listener и проверка его новой квитанции и порта 18767. Затем реальная приёмка через Safari с ручным запуском модели. Успешного ответа модели в этой выкладке пока нет.

## Выкладка 0.18.74 на ALEX — 03.12.2026

- Владелец разрешил выкладку. PR #165 слит как `f8d5e71c29a654ba3c1d95c68f1eb432ef26f512`. PR Windows CI 46987972177 прошёл 6 из 6, Edge CI 46987972114 и workflow публикации 47203835270 успешны. Внешний ZIP и все 84 записи манифеста независимо проверены. SHA-256 `e81a52d1a0da918699562abfc91ac6438ab4fd6216057476f8520d983f0027d1`.
- В каталог добавлена .74. MCP Worker v73 `b3075f49-0142-4c5d-aefa-c1d51b282ed6`, deployment `f750927e-a730-4e85-aefc-79a3b6569ba1`. Все семь опубликованных модулей совпали с `main` по SHA-256, семь остальных привязок, настройки runtime и mobile Worker v5 сохранены. Откат каталога v72 `65cd6a9e-544e-4c2e-a229-d1c0bcaae5a0`.
- Попытка установки началась в 21:15 UTC. Старый listener остановился, затем Windows вернула `maintenance_user_runner_mobile_listener_registration_failed`. Новый MCP не установлен. Живые проверки подтвердили откат: ALEX .72, три службы Running, 18767 снова слушает loopback, последняя успешная синхронизация пользователя и resident updater остались .72. Модель во время обновления не запускалась. Причина Windows COM в .74 была скрыта общим кодом стадии.
- Кандидат .75 обновляет существующую регистрацию Task Scheduler без повторной передачи SDDL прежнего владельца. Сравнение исходного и итогового security descriptor сохраняется. Windows fixture дополнительно проверяет переключение из реального LocalSystem и возврат ACL. В отчёте регистрации ошибки COM сведены к ограниченному набору причин. После прохождения CI нужен отдельный допуск к выкладке .75. Затем штатный `start_listener` и реальный тест Safari.

## Удалённое переключение панели — кандидат 0.18.74, 02.12.2026

- Владелец сообщил, что доступа к рабочему столу ALEX нет и не будет. .73 опубликована, но применять её к работающей панели нельзя: стадия MCP завершится отдельно, а обновление исходного пользователя отложится.
- .74 сохраняет исправление CUDA-параметра из .73. Новый шаг проверяет исходный SID, интерактивный режим Limited, единственную команду и динамический PID listener, целостность файлов прежнего и нового выпуска, ACL и свободный Strata-порт. Переключается только существующая штатная задача панели. Установка сохраняет исходный logon trigger и ACL задачи, файлы модели, SQLite и ключ. Запуск listener выполняется отдельным подтверждённым `start_listener`.
- Updater выполняет переключение задачи и синхронизацию исходного пользователя до обновления MCP. При отказе обновления предусмотрен возврат пользовательских файлов и предыдущей регистрации задачи. Отдельный fixture проверяет работу Windows Task Scheduler с временной задачей и локальным синтетическим listener. Отказ при запущенной или неподтверждённой Strata сохраняет прежний выпуск.
- Кандидат .74 требует Windows и Edge CI и отдельного согласия владельца на выкладку. После применения сверить версию MCP и resident updater, квитанцию `user_runner_synced`, ожидаемое закрытие порта 18767, отдельно согласовать `start_listener` и провести настоящую приёмку Safari. Live ALEX пока .72, откат каталога к MCP Worker v72 `65cd6a9e-544e-4c2e-a229-d1c0bcaae5a0`, мобильный Worker v5.

## Выпуск 0.18.73 и состояние ALEX — 02.12.2026

- Владелец разрешил выкладку 0.18.73. PR #163 слит в `main` как `6f9dc81ff4d184b6b5177f89b20ff3890a3952e5`. PR Windows CI [46983752739](https://github.com/vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs/actions/runs/46983752739) прошёл 6 из 6, Edge CI [46983752766](https://github.com/vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs/actions/runs/46983752766) и workflow публикации [46984768860](https://github.com/vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs/actions/runs/46984768860) успешны.
- GitHub prerelease `ktk-update-v0.18.73`, внешний `KTK-Update-0.18.73.zip` 61752118 байт, SHA-256 `98c612730e3062b5bbf5c553097066ada05f057e6e964a8d674cf8f5290ac66a`. Независимо скачанный ZIP, выложенная контрольная сумма и digest GitHub совпали. Внутренний ZIP и 83 записи MANIFEST проверены по SHA-256 и длине, версия и source SHA совпали. Setup в выпуске помечен `TEST-UNSIGNED`.
- В MCP Worker добавлена ровно одна запись .73 во второй shard. MCP Worker v72 `65cd6a9e-544e-4c2e-a229-d1c0bcaae5a0`, deployment `867a2103-b6d1-4138-96e6-59c44d474ffb`, 100%, каталог 30 записей. Скрипт, параметры runtime и остальные семь привязок совпали. Откат каталога v71 `d55afc86-ac7e-4797-b196-15a4c955e831`. Worker мобильной панели остался v5 `a8321934-9252-4338-883d-8daad6da39da`; `/` и `/api/status` без сессии дали 302 в Access.
- ALEX остаётся на .72, порт 18767 наблюдается на loopback. Обновление сначала меняет MCP, а затем обновляет original-user runner. Работающий listener приводит к `user_runner_mobile_panel_running` на втором шаге, а тот же выпуск нельзя повторно применить поверх уже обновлённого MCP. Поэтому установку пока не отправляли. Фиксированных действий остановки `KTKQwenMobilePanel` в удалённом MCP .72 нет. Следующий шаг: штатно остановить старую задачу из исходной сессии Windows после проверки модели, снять только её проверенную регистрацию прежним `Configure-KTKMobileStartup.ps1 -Remove`, проверить закрытие 18767, применить .73 и зарегистрировать listener штатным отдельно подтверждённым `start_listener`. Провести реальную приёмку в Safari по плану ниже. Версия для отката Windows .72. Модельные файлы, история и ключ не менялись.

## Ручная загрузка из Safari — 02.12.2026

- Владелец открыл чат в Safari и нажал «Загрузить». Панель получила от ALEX `sc117_lifecycle_start_unconfirmed_manual_attention_required`. Это подтверждает путь через Access и подписанный запрос к мобильному listener. Новая генерация и выгрузка ещё не проверены.
- Исходный код Strata v0.2.17 (`12d491da4a6904eb49aaa6f2f63ec4b1a17582e3`) показывает, что `--kv-streaming` принадлежит установщику. CUDA-движок принимает `--kv-resident`; переданный .72 параметр попадает в ветку `unknown argument`. Отдельный живой журнал аварии недоступен. Исправление .73 переводит `on/off/auto` в нативный параметр по правилам Strata и сохраняет точный старый профиль в `run-config.pre-<sha256>.json`. Окно 262144 остаётся настраиваемым, его устойчивость на ALEX не измерена.
- ALEX .72: порт 18767 наблюдается на loopback. Отчёт установки от 01.12 `local_ai_job_invalid_or_expired`, trusted task Ready. Запрос диагностики дважды отклонён, нового отчёта нет. В .73 чтение статуса/plans и проверка компонентов используют прежний original-user task и могут работать при таком отчёте. Отдельная CUDA-приёмка по-прежнему требует выполненную подготовку и одноразовое подтверждение.
- Исторический CUDA PASS от 23.11 подтвердил два ответа и остановку, Strata 0.1.63 cuda13 и шесть SHA-256. После запуска из Safari окончательное состояние Strata не установлено. Не повторять загрузку вслепую. Скачать веса повторно не требуется по имеющимся данным.
- Далее: CI кандидата .73 и отдельное согласие на выкладку. Действующий updater блокирует установку при работающем мобильном listener. Перед установкой потребуется остановить только проверенную задачу `KTKQwenMobilePanel` и подготовить её регистрацию с пути .73 штатным способом. Доступный MCP .72 предоставляет только запуск listener, поэтому остановка старой задачи требует доступа владельца к ALEX. Не останавливать произвольный процесс и не обходить проверку updater.
- После установки запустить listener с отдельным подтверждением, затем в Safari проверить явную загрузку, русский потоковый ответ, стоп, историю, выгрузку и повторную загрузку. Откат Windows на .72 и сохранённый старый профиль возможны только после подтверждённой остановки. Ключи, файлы модели, mobile Worker v5 и текущий MCP Worker этой веткой не менялись.

## Вход Safari и сертификаты Access — 02.12.2026

- iPhone показал `access_verification_unavailable`. Workerd с production compatibility воспроизвёл исключение на `redirect: "error"` и тот же 401 на исходном Worker. Режим `manual` проходит проверку подписанного токена, при этом ответы с редиректом отклоняются. Edge CI 46742769143, PR #161, коммит `22d73a8d74aeb56ae28572db492a4b7ca2c889d7`.
- После разрешения владельца активирован mobile Worker v5 `a8321934-9252-4338-883d-8daad6da39da`, deployment `91bf8bd1-691e-4035-9133-17b27ee857d8`, 100%. Хэш опубликованного модуля совпал с Git; пять привязок и параметры runtime унаследованы. Откат mobile Worker v4 `70963d77-717e-45a0-94df-db7c4b0af21a`.
- Проверки без входа: `/`, `GET /api/status` и `POST /api/load` перенаправляют в Cloudflare Access. ALEX 0.18.72 и политика входа не менялись. Авторизованное открытие с iPhone и реальный ответ модели ожидают владельца.

## Мобильная проверка браузерной сессии — 01.12.2026

- После первой выкладки исправления iPhone вновь показал `access_denied`. Access зарегистрировал разрешённые входы. Добавлена проверка JWT из `CF_Authorization` при отсутствии assertion-заголовка. Подпись, зафиксированный issuer, aud, срок действия и email проверяются для обоих источников. Неоднозначные cookies и неверный явный заголовок отклоняются. Ошибка содержит ограниченный `reason` без данных входа.
- По разрешению владельца слит PR #159, коммит `438b3d5ceb7fe1ac220b564aef8481a7e44f4429`, Edge CI 46741256355 успешен. Mobile Worker v4 `70963d77-717e-45a0-94df-db7c4b0af21a` активен на 100%, deployment `62cb6f62-8139-4bb6-8ac3-c437405f2e97`. Опубликованный модуль совпадает с Git, пять привязок идентичны v3. Откат mobile Worker v3 `abe2942c-80f2-4660-ba66-b95cc61dee8d`.
- Внешняя проверка без входа: `GET /api/status` и `POST /api/load` дают 302 в Cloudflare Access. Успешный авторизованный ответ и реальная генерация ожидают проверки на iPhone. Привязки, политика входа и Windows не менялись.

## Исправление Access на мобильном Worker — 01.12.2026

- Реальный вход владельца был разрешён Access, но панель вернула `access_denied`. Подтверждённый дефект: экспорт напрямую передавал Cloudflare ExecutionContext в аргумент функции загрузки JWKS. Тест реальной сигнатуры воспроизводит 401 на прежнем исходнике и проходит после исправления, сохраняя отказ чужому email.
- С разрешения владельца слит PR #157, коммит `a1a481246867cccc33236554c71d867a98efecaa`, Edge CI 46736465558 зелёный. Активен mobile Worker v3 `abe2942c-80f2-4660-ba66-b95cc61dee8d`, deployment `96547a8e-3dbb-42fe-b6a6-b8c9bcfeec1b`, 100%. Хэш опубликованного модуля совпал с Git. Пять привязок унаследованы, включая общий ключ, настройки Access и ALEX 0.18.72 не менялись.
- Запросы без входа к `/`, `GET /api/status` и `POST /api/load` перенаправлены в Cloudflare Access. Откат к версии `b797ecb2-7a2a-4ca4-9b10-24ae46ec8252` сохраняет ключ, но возвращает дефект обработки JWT. Отключение workers.dev закрывает вход. Продолжается авторизованная проверка владельцем с iPhone, результат генерации в Safari ещё не получен.

## Защищённый мобильный вход — 01.12.2026 20:07 UTC

- На ALEX KTK 0.18.72. `pairing_prepare` попытка `1057b5bf8ae7d78a8e32bfd048319e98` и `pairing_import` `881cda723ac055fe638795157fc6f9cf` завершились с кодом 0. Исходная Windows-сессия сообщила `pairing_imported=true`, `key_state=verified`. Общий ключ помещён только в закрытый mobile Worker и доставлен на ПК в запечатанном виде. Подтверждение совпадения через подписанный запрос Worker → ALEX ожидает авторизованного входа.
- `start_listener` попытка `13d88b403bf6c875323a1c7d462548c5` завершилась с кодом 0; получен отчёт от 20:05:47 UTC и отдельное наблюдение порта 18767 в состоянии `loopback_listening`. Установка и запуск панели не запускали модель.
- Mobile Worker активной версии `b797ecb2-7a2a-4ca4-9b10-24ae46ec8252`, deployment `0ae74fd2-7c55-4b6c-a09b-9de1e45de50a`. Хэш кода совпадает с ранее закрытой версией; проверены VPC binding, наличие секрета, совпадение AUD и одного разрешённого email. Включён только основной workers.dev адрес, previews выключены. Запросы без авторизации к `/`, `GET /api/status` и `POST /api/load` получили 302 в Cloudflare Access.
- Адрес для приёмки: https://qwen125b-mobile.vl-ktk.workers.dev/. Откат входа: отключить основной workers.dev адрес, previews оставить выключенными; секрет и зашифрованную историю сохранять. MCP Worker и выпуск Windows в этих действиях не менялись.
- Осталась авторизованная приёмка из Safari iPhone: статус ALEX, явная загрузка модели, реальный русский потоковый ответ, остановка генерации, проверка сохранения истории после обновления страницы и явная выгрузка. Без успешного прохода нельзя утверждать живую работу iPhone, совпадение ключей или новый CUDA-ответ.

## Проверка исходной Windows-сессии — 01.12.2026 19:38 UTC

- Истёкший preview был отклонён до запуска. После свежего согласованного запроса и промежуточной ошибки транспорта попытка `b444452d240210fb4648f31b3a9ac360` на установленной .72 завершилась с кодом Task Scheduler 0. Соотнесённый отчёт исходной пользовательской сессии от 19:38:48 UTC показывает `key_state=absent`. Для `inspect_key` предыдущее завершение с кодом 28 больше не воспроизводится.
- Следующий одноразовый план: `pairing_prepare`. Подготовка плана не изменила ключи. Нужны отдельное подтверждение владельца, действительный отчёт с публичной частью пары, защищённый импорт общего ключа, listener и проверка Safari. Модель не запускалась.

## Live 0.18.72 — 01.12.2026

- Владелец разрешил выкладку. PR #153 слит как `d4de7e41f6428e9fcbc8f2ccca49b2d980e75f88`. Edge CI 46723781531, Windows CI 46723781492 и выпуск 46724856090 прошли. Внешний ZIP независимо скачан, SHA-256 `a9fd7e4a495bdbfdf7463837501e361b5a906e0a710544c4993be9abfbfa68bc`. Внутренний ZIP и его MANIFEST сверены.
- MCP Worker v71 `d55afc86-ac7e-4797-b196-15a4c955e831`, deployment `583cd80c-bc0d-48bb-b470-95a5a370dcbe`. Модули и остальные семь привязок идентичны предыдущей версии. Запись .72 добавлена во второй shard, всего 29 записей. Откат Worker v70 `8632899e-e0e0-45f7-aa5b-54f12e6e0c0c`, Windows .71. Два первых запроса были отклонены шлюзом `release_not_approved`; последующий запрос запустил установку, подтверждённую квитанциями.
- ALEX MCP 0.18.72, три службы Running. User runner synced 19:23:44 UTC, MCP updated 19:23:47 UTC, resident Updater upgraded 19:23:52 UTC. Чтение старого отчёта CUDA теперь возвращает «Париж» без искажения. Повторной генерации или скачивания не было.
- Следующий шаг: одноразовое подтверждение инспекции ключа владельцем, проверка фактической стадии PowerShell, далее по результату — запечатанное сопряжение и listener. Mobile Worker пока выключен. Управление с iPhone и новая реальная генерация пока не подтверждены.

## ALEX 0.18.71 и кандидат 0.18.72 — 01.12.2026

- ALEX доступен, MCP запущен, установлена 0.18.71. Последний `inspect_key` `82f908c040fc22a81187676537f759f0` завершился кодом Task Scheduler 28, в окне попытки, без квитанции. Задача Ready, loopback 18767 не слушает. Ключ, синхронизация и доступ Safari пока не подтверждены.
- Историческая CUDA-приёмка 23.11 проверила SHA-256 всех шести файлов и две генерации на RTX 3090 Ti с выгрузкой. Ошибка кодировки видна при чтении отчёта. Свежий `local_ai_job_invalid_or_expired` не подтверждает потерю модели.
- PR #153: фиксированные стадии 40–47 локализуют неуспешный запуск без вывода PowerShell. Изолированный процесс использует RemoteSigned, сохраняя проверки ACL и хэшей; политика машины не меняется. Корректный, но просроченный запрос подготовки пропускается без изменения отчёта, скачивания и запуска. Windows PowerShell 5.1 читает UTF-8 отчёт CUDA явно. Production пока на .71.
- После CI и согласованной выкладки .72 сначала перепроверить статус и получить отдельное одноразовое согласие на `inspect_key`. Для результата 40–47 проверять конкретную стадию; для отсутствующего ключа продолжить `pairing_prepare` и импорт запечатанного ключа согласно существующему плану. Затем отдельно запустить listener, проверить Access, реальную генерацию, stop и выгрузку в Safari iPhone. Windows rollback .71, MCP Worker откат на версию, активную непосредственно перед .72.

## Live 0.18.71 — 28.11.2026

- ALEX tunnel restored 13:23:21Z, healthy four connections. Release ktk-update-v0.18.71 at 92fe60f2670e2cf8eca4aaf6361d190a86051283, final PR CI passed and publish run 45907158908 all three jobs succeeded. Published ZIP SHA256 fe3cdb32519a26aa45ab7754b0de3bcad4f0d804a3bd1e9a1420b5514d7a8032; unsigned candidate, no independent local hash calculated. Catalog only update: active Worker 8632899e-e0e0-45f7-aa5b-54f12e6e0c0c deployment 305c65d3-e931-4c25-901c-83572841e6db, all eight bindings retained and 28 catalog entries. Rollback Worker a1531775-e6d8-42c1-a7e9-0e0f45bbe6ec deployment 8a813b59-aaeb-42ea-af12-7a4e07a855c3.
- ALEX 0.18.71 updated at 13:35:51.162Z, user_runner_synced 13:35:47.660Z, resident updater upgraded 13:35:55.976Z, all three services Running/Automatic; ACL protected with no conflicts. Windows rollback .70. Initial apply response generic error but final updater evidence verified. No new model/key actions.
- New read-only scheduler evidence for old pairing attempt 2c4361d51ad5c29eb6a5c42a67700857: last_result 1, last_run_utc 2026-11-26T22:13:58.000Z, last_run_matches_attempt_window true; expired_without_report, Ready, pending false. Confirms a scheduler run with nonzero result in the attempt window, not exact cause. Old runner only generic exit 1; next fresh owner-confirmed pairing_prepare on .71 will provide bounded stage exit codes. No reuse of old plan. Key/listener/inference not verified.

## 0.18.71 versioned candidate checkpoint

- Initial PR #152 diagnostic CI passed: Edge 45903917218, Windows 45903917392. Version bump now staged across packaging, explicit upgrade gates, test expectations and fixed mobile paths; previous .70 retained. Final versioned CI and release asset not yet verified. Live ALEX .70 ready at 22:26:53Z; no new key request. Next after versioned CI: merge, verify published release digest, recheck current deployed Worker and ALEX, approve catalog entry, update, then read existing scheduler evidence before any new job. No production modifications in this checkpoint.

## 0.18.71 diagnostic candidate — 27.11.2026 (Kyiv)

- Live .70 pairing_prepare was owner-confirmed; run returned queued, attempt 2c4361d51ad5c29eb6a5c42a67700857. Subsequent polls were Ready/queued_or_awaiting_start, then Ready/expired_without_report, pending false, result null. No key or inference evidence. Do not reuse confirmation. All three services and parent ACL health verified; actual task failure unknown.
- Source candidate adds fixed process exit codes for failure stages even before any trusted job receipt can be written, and reads only numeric last task result and timestamp from already-verified fixed task via SYSTEM. Timestamp is correlated to attempt window, not claimed as proof of execution or completion. Tests added for privacy, stage mapping, and stale metadata. No new action or permission, no live changes; packaging/version bump and CI still pending.
- Live .70 rollback checkpoint: Windows .70, Worker a1531775-e6d8-42c1-a7e9-0e0f45bbe6ec. Next: version and test candidate, deploy if approved, inspect old scheduler result before any new key attempt. If result shows no interactive user or access failure, diagnose that actual condition rather than blind retries.

## Live 0.18.70 — 27.11.2026 (Kyiv)

- Final candidate CI Edge 45901205687 and Windows 45901205745 SUCCESS; PR #151 merged d65b36ed8038b723e3f6816f3869fce972d9d042. GitHub prerelease ktk-update-v0.18.70 observed directly: KTK-Update-0.18.70.zip 58.9 MB, published asset SHA256 d71901d242df35becacbeb6e1b982fbf8ceab9bda55ba8d390473e73f64c26c0. Setup TEST-UNSIGNED. Independent local ZIP hashing not performed.
- Cloudflare qwen125b-mcp Worker v69 a1531775-e6d8-42c1-a7e9-0e0f45bbe6ec active 100%; previous rollback v68 0c4fcd5d-751b-443b-8218-3c920f368098, deployment bfb90b8f-5da7-4691-bebe-da0dbbc39854. Settings-only catalog addition, 27 total entries, all eight binding names/types present; no secrets rotated or model activity. First PATCH rejected HTTP415, corrected to multipart then verified. 
- ALEX updater started 22:11:10.779Z on 26 Nov, final updated .70 at 22:11:46.481Z despite connector generic error. admin_status .70 ready. User runner synced 22:11:42.3906141Z; resident updater upgraded .70 at 22:11:51.3422329Z; all three services Running/Automatic, ACL roles protected/no conflicts. Windows rollback .69; version rollback alone does not undo original .69 ACL migration. Last mobile job read before final updater rotation: trusted Ready, pending false, not_reported. No verified pairing key, listener, or mobile inference. Next: fresh pairing_prepare and separate owner confirmation; inspect structured refusal or correlated result. No prior confirmation reuse. 

## 0.18.70 versioned diagnostic candidate — 26.11.2026

- PR #151 first diagnostic-only CI at fbf9ad0f3a0ab82c719411419db122546289b033: Edge 45899187179 SUCCESS, Windows 45899187103 SUCCESS. The candidate now stages .70 package/version paths, installer, explicit upgrade gates, rotation 070, and bounded ACL diagnostics. Existing .69 exact ACL repair remains restricted to .69; no new rights change intended. Final versioned CI not yet confirmed.
- Live ALEX checked 21:52:43Z: .69 installed, MCP ready; mobile job trusted Ready, not_reported, pending false. No key pairing report. Live Worker .69 catalog remains unchanged. Rollback for any future .70 Windows deployment is .69, Worker version 0c4fcd5d-751b-443b-8218-3c920f368098. No production changes in this candidate. Actual mobile run failure remains unknown; next final CI, release digest, approved catalog rollout, install, new owner confirmation and actual receipt.
 
## Mobile run rejection diagnostic candidate — 26.11.2026

- Live Windows 0.18.69 and Cloudflare version 0c4fcd5d-751b-443b-8218-3c920f368098 unchanged. Reconnected Qwen 125 now exposes all three setup tools; prepare(pairing_prepare) returned ready and owner confirmed. Run returned generic Tool execution unavailable or denied; subsequent SYSTEM job status trusted Ready, not_reported, pending false. No verified key or listener. Do not reuse the prior confirmation.
- Source defect: callLocalUpdater discards all non-2xx responses, including fixed mobile HTTP 409 codes. Candidate returns only allowlisted mobile-run refusals as structured non-success results; authorization and one-shot confirmation unchanged. Tests cover allowed refusals, unknown code, extra fields, non-409 and malformed JSON. The actual live cause remains unknown. No changes to secret, model, ACL or deployment. Candidate not released; CI and packaging/version bump still required before any production rollout. Cloudflare rollback bc3e41ce-4c9d-4f02-a9c6-67f5fa41de03; Windows rollback .68; source base 17b688deaa4e4f2700d6ef5a902ba357ab085585.
- Next: test candidate, release with new version after approval if needed, obtain fresh plan and owner confirmation, observe concrete refusal or actual queued job. Do not treat refusal as success.

## Live 0.18.69: original-user migration success — 26.11.2026 (Kyiv)

- Owner continued the targeted ACL repair rollout after the exact scope was described. PR 150 candidate 12afd91e739cfd9c623b6ec2e1df17f8823a6226; Edge 45886464207 and Windows 45886464204 SUCCESS, including native isolated exact ACL repair/rollback, CNG and task registration. Merged c3d8e8c9338e662f23f505c34eb45c481d2b1dbd; main Edge 45886986750 and release 45886986786 SUCCESS. Immutable prerelease ktk-update-v0.18.69, ZIP SHA256 e6801fbe0f6a5facdc5dbc51245506cccd652fd0652d9ecd1bc9c17246af0d61.
- MCP Worker 100% version 0c4fcd5d-751b-443b-8218-3c920f368098 deployment bfb90b8f-5da7-4691-bebe-da0dbbc39854. Prior rollback bc3e41ce-4c9d-4f02-a9c6-67f5fa41de03 deployment e0a8f449-6aaf-46d0-a724-10bc9eb9bbff. Same verified Edge modules, 26 catalog entries, preserved all 25 prior entries and existing bindings/secrets. Windows rollback .68 archive digest 75fdb5d3fd4585b536f734643151111d0cf509ccd57440b20ebc3e4005f4db7b.
- Update_apply connector returned error but actual updater status updated .69 at 2026-11-26T20:43:05.429Z. admin_status .69 ready at 20:43:01.205Z, Updater rotation upgraded .69 at 20:43:10.0643363Z, all three services Running Automatic. Fresh receipt user_runner_synced at 20:43:01.0398129Z. KTK owner administrators, protected true, conflicts []; Updater/public likewise protected true and conflicts []. This confirms successful migration and registrar return in source, not independently observed mobile task execution. The persistent original DACL backup is expected by successful source path at fixed Updater/mobile-parent-acl-069.backup.json; no separate readback available. A Windows version rollback alone does NOT undo the successful ACL migration; restoration would require separately approved fixed ACL rollback from that local backup and unchanged-DACL verification. Original task old last_result 1 dates to previous expired job, not this migration. Pending reboot unchanged, no model download.
- Next blocker: connected Qwen plugin still has no mobile_setup_prepare/run/job_status or mobile_setup_status tool in tool discovery. Refresh the existing MCP tool list and reauthorize new qwen:mobile:setup scope through supported user connection workflow. Do not bypass tool scope with raw authenticated calls or repurpose updater. Verify actual mobile task, then prepare sealed key pairing, explicit per-operation confirmations, Cloudflare secret synchronization, listener start, Access-protected ingress and iPhone acceptance. No key created, no mobile ingress enabled, no current inference verified. Main/production source and rollback IDs above.

---

## 0.18.69 exact inherited Users write-mask repair candidate — 26.11.2026

- ALEX .68 installed, all three services Running, receipt still reports exactly one KTK inherited Users allow write-mask 278; Updater/public protected and no conflicts. Current main b013514b20dc0c1f7b29164ae23ccf90bc008d6a, installed source 1eb85ae8416a5a4e87ffa089544df4e51cc22553. Live Edge bc3e41ce-4c9d-4f02-a9c6-67f5fa41de03 unchanged.
- .69 candidate converts the existing simple canonical parent allow ACEs to explicit rules and removes only the observed 0x116 write bits from the one exact inherited BUILTIN/Users ContainerInherit ACE. No changes to ProgramData or child ACLs. Refuses different ACL evidence, complex/deny rules, non-admin owner, reparses, more than 64 immediate children, any inheriting immediate child or changed child DACL. Before applying it stores the before/after DACL in an atomic create-only SYSTEM/admin protected backup at fixed Updater/mobile-parent-acl-069.backup.json; verifies the exact parent/child snapshot and existing narrow metadata grant. Existing rollback restores and checks prior DACL, refuses concurrent change. The persistent backup remains local; no raw ACL/sid output. Native fixture exercises exact mask, unchanged other rules, protected children, backup, refusal, rollback. Actual descendant protections and native DACL round-trip behavior on ALEX are not yet established. No guarantee a live retry will succeed.
- New version .69, fixed release path, rotation 069, diagnostic retained. CI pending; source only. No live ACL change, no production deployment or secret sync. Apply only after CI and explicit owner approval of this precise change; original parent inheritance will become disabled with the retained ACEs converted to explicit. If child guard refuses, do not broaden changes. Live rollback .68 and Edge version above. Keep model untouched.

---

## Live 0.18.68: actual ACL evidence — 26.11.2026 (Kyiv)

- Exact candidate 0f7a1d2cafb36b5bc2fb3d1d37c044394547b35e, Windows CI 45879640656 and Edge 45879640637 SUCCESS. PR 149 merged exact 1eb85ae8416a5a4e87ffa089544df4e51cc22553. Main Edge 45880165894 and release 45880165913 SUCCESS. Immutable prerelease ktk-update-v0.18.68, outer ZIP sha256 75fdb5d3fd4585b536f734643151111d0cf509ccd57440b20ebc3e4005f4db7b.
- Cloudflare MCP 100% version bc3e41ce-4c9d-4f02-a9c6-67f5fa41de03 deployment e0a8f449-6aaf-46d0-a724-10bc9eb9bbff, previous rollback 58511a83-efa4-4932-9241-aadd96b17d12 deployment d67d3195-353d-4230-940a-5b77d082c6bd. Identical verified Edge modules, 25 catalog entries (24 preserved plus .68), all existing secret bindings/DO/VPC/OAuth generation retained.
- Windows update_apply returned connector error but update_status verified updated at 2026-11-26T19:07:04.822Z; admin_status 19:07:20.298Z installed .68, MCP ready, all three services Running, Updater .68 upgrade success 19:07:09.5207813Z. Rollback release .67 remains catalogued.
- ACTUAL ACL receipt .68 at 19:07:00.7993857Z: KTK role owner administrators, inheritance protection false, exactly one observed conflicting allow rule class users, write_mask 278 (0x116: WriteData/CreateFiles, AppendData/CreateDirectories, WriteExtendedAttributes, WriteAttributes), inherited=true, inheritance=1 (ContainerInherit), propagation=0 (None). Not truncated. Updater and public both administrators-owned, inheritance protection true, no matching conflicts. This is not an inherit-only ACE. Existing strict preflight fails before applying new metadata grants, error user_runner_mobile_acl_existing_write_untrusted. Do not misstate the masked rights as complete ACE or a proven effective-access exploit. No raw DACL, descendant ACL, full ACE mask or user identity observed.
- Recommended next: owner must explicitly approve targeted removal of those inherited write bits from BUILTIN/Users on the fixed KTK parent only, preserving all other rights and existing protected children. Need candidate with exact precondition (single observed rule, matching owner/flags/write bits), backup/rollback, preservation checks for other ACEs, descendant impact checks and native fixture. Stop if evidence differs or other KTK applications/children could be affected; do not change ProgramData itself or existing protected Updater/public ACLs. Do not silently skip ancestor trust validation. Alternative architecture that requires no rights change must be reviewed and tested separately. No ACL edits applied by this diagnostic, no first key sync, no mobile listener proof. Live mobile Worker remains disabled; pending reboot unchanged. No model download. Source and production rollback information above.

---

## 0.18.68 bounded ACL diagnosis candidate — 26.11.2026

- Verified ALEX .67 installed and healthy, exact failure user_runner_mobile_acl_existing_write_untrusted remains at 18:51:54Z. Source main 352e3191eabc4b0c152051bc855de301ff985e2c; installed release b5333e604e53bf4386d7920b27238106481e7aed. Existing MCP tools do not expose ACL details. No arbitrary shell or external access used.
- Candidate .68 reports fixed directory roles ktk/updater/public, owner class, inheritance protection, up to four conflicting Allow ACE classes per directory (write mask, inherited, inheritance and propagation flags); no raw path, SID, username, SDDL or secret. Uses existing SYSTEM release receipt and bounded LocalService diagnostic normalization. Does NOT alter original strict ACL checks, grant extra permissions or remove existing ACEs. Keeps approved metadata-only grant, retries only the fixed runner migration; no model job. New .68 version/path/rotation 068, older release history retained. Native isolated ACL fixture and source regressions added. CI pending.
- Actual cause beyond write-mask overlap still unknown. After validated release inspect pc_install_diagnostics.user_runner_sync.mobile_acl and decide targeted fix using real evidence. No production mutation in this checkpoint. Live .67 and Cloudflare 58511a83-efa4-4932-9241-aadd96b17d12 unchanged, mobile disabled, key not synced. Rollback source 352e3191eabc4b0c152051bc855de301ff985e2c; Windows .67.

---

## Live 0.18.67: precise original-user migration blocker — 26.11.2026 (Kyiv)

- Owner continued the approved mobile rollout. PR 148 source dd48c5546eeeb87d7843dfea2752d5f1be61cc3b; Windows CI 45717052217 and Edge 45717052215 SUCCESS. Merged exact b5333e604e53bf4386d7920b27238106481e7aed, previous main faa03f8a1df24f5168f8988e261915f4ef23ff95. Main Edge 45878460561 and verified release 45878460674 SUCCESS. Immutable prerelease ktk-update-v0.18.67, outer ZIP SHA256 62edc5a6cd77c7d6d26e375a6e56e99f349325e8bb54f8dc9646390af7b08c7f.
- Cloudflare MCP production 100% version 58511a83-efa4-4932-9241-aadd96b17d12 deployment d67d3195-353d-4230-940a-5b77d082c6bd; prior rollback version 59f6ef11-a648-4401-9d09-b5458c5bacac deployment 6a95f1fe-10bc-41db-8550-0f2007c45576. Exact same verified Edge modules, added .67 to second catalog shard; 24 total entries, all existing secret bindings, OAuth generation, DO, VPC retained. Existing .66 digest 5baf9abe303c9822b75bbc2e003578c46ec53ba2ee85e89a87fdb304546b822f retained.
- Windows update_apply returned connector error, but update_status observed running then updated at 2026-11-26T18:49:58.048Z. admin_status 18:50:10.765Z installed .67, MCP ready, all three services Running Automatic, Updater upgrade .67 confirmed at 18:50:02.7143469Z. No restart of OS or model download requested.
- Exact new failure: user_runner_mobile_acl_existing_write_untrusted, .67, 18:49:54.1378457Z. The source throws this inside the preflight enumeration of ProgramData/KTK and ProgramData/KTK/Updater ACLs if a non-SYSTEM/non-Administrators Allow ACE intersects the write mask. This happens before the staged metadata grants are applied. The bounded receipt does NOT identify which directory, trustee, inheritance/propagation, or actual rights triggered the rejection. Do not assume malicious permission or effective access: could be inherited-only or creation-only ACE; real ACL is not observed. Do not remove existing ACLs, relax checks, or authorize unrelated access without evidence and explicit scope approval. Existing user task Ready, old last_result 1 and stale expired job unchanged; no new mobile key/listener verified. Mobile Worker remains disabled.
- Next: add fixed read-only bounded ACL diagnostic (directory role, trustee class, access mask, inheritance/propagation, owner class; no raw account names, SID, ACL or secret) via verified SYSTEM path, or obtain the same evidence using authorized local original-user/admin session. Then choose targeted remedy, with tests and rollback. Avoid blind retry of .67 or rerunning model prep; do not overwrite immutable releases. New numbered release needed for any actual code change. Live Windows rollback .66, Edge rollback 59f6ef11-a648-4401-9d09-b5458c5bacac. No actual first mobile secret sync or iPhone acceptance.

---

## 0.18.67 migration recovery candidate — 26.11.2026

- ALEX live .66, MCP ready, all three services Running, updater_status updated, user_runner_sync_failed still present at 2026-11-25T22:52:45Z. Exact installed source ec31daa2ecd623a352069adead43df7c30904e02; main faa03f8a1df24f5168f8988e261915f4ef23ff95 differs only HANDOFF. Existing .66 immutable release and production Worker 59f6ef11-a648-4401-9d09-b5458c5bacac unchanged.
- Confirmed source defect: Sync-KTKUserRunner catch discards all specific failure codes, including ancestor ACL checks and registrar failures, producing user_runner_sync_failed. The actual ALEX cause cannot be recovered from the existing bounded receipt. .67 preserves fixed error categories and stage-specific fallback (stage_files, replace_files, CUDA registration, ancestor metadata, mobile registration), rejects missing/changed backup or target before rollback. Retains original consented narrow ACL grant and all task identity checks. No general remote command or new permissions. New numbered .67 migration, recovery allowlist, updater rotation 067 and exact release runner path; preserve .66 and older rollback history. No model job requeue.
- New source regression tests; CI pending. This is a diagnostic/retry candidate, NOT proof that actual migration cause is repaired. No new live deployment, ACL mutation, key, or model action. Before release confirm new CI and owner approval for actual .67 rollout. If ACL preflight refuses an untrusted ancestor owner/write ACE, do not change shared parent rights without explicit separate consent. Next read exact .67 receipt, address only the identified cause. Mobile Worker remains disabled, no secret sync. Source rollback faa03f8a1df24f5168f8988e261915f4ef23ff95, installed rollback .66 (or .65 if needed).

---

## Live 0.18.66 rollout checkpoint — 26.11.2026 (Kyiv)

- Owner approved deployment, narrow ancestor metadata ACL migration, and first mobile key setup. Exact merged source ec31daa2ecd623a352069adead43df7c30904e02, prior main 8cb52e6381233fa9640f07fc3fa9959f6a24fb6a. Main CI 45714863139 and verified release 45714862932 SUCCESS. Published prerelease ktk-update-v0.18.66, archive sha256 5baf9abe303c9822b75bbc2e003578c46ec53ba2ee85e89a87fdb304546b822f.
- MCP Worker production deployed 100% version 59f6ef11-a648-4401-9d09-b5458c5bacac, deployment 6a95f1fe-10bc-41db-8550-0f2007c45576, etag eb9d74b95844e6a2a4e6fa2b72b7922b69105c84b93b2a2232e99eb69dfdd47f. Prior rollback version 8509dde5-bf9c-43a6-b1ae-e0608d50bcba / deployment 7f4f1e3d-dd07-4a63-83f4-3d1ddbaca495. All 22 existing release entries and three secret bindings retained, added .66 (23 total); existing OAuth generation/DO/VPC preserved.
- ALEX update_apply returned connector error but update_status confirmed running then updated at 2026-11-25T22:44:28.989Z. admin_status 22:44:43.170Z verifies installed .66, MCP ready, three services Running Automatic; Updater upgrade .66 confirmed 22:44:33.3195451Z. Prior rollback release .65 sha256 d88a8da9a1fdd0a13cddd3e8d44936b2dc181f9730d8e82a4b2fae5f27569c6b remains catalogued.
- BLOCKER: user_runner_sync code user_runner_sync_failed, version .66, 22:44:25.1322465Z. Existing original-user updater task Ready, last result 1 from 12:01:54Z, prior stale local AI report local_ai_job_invalid_or_expired. Exact sync failure cause unknown; no claim that ACL migration or new mobile task succeeded. No new key created or synced; mobile Worker remains disabled, prior version 7ee69880-4b03-4361-ad8f-5c77d4b44633, no mobile secret binding at preflight. Plugin tool discovery still has no mobile tools; separately consent to mobile scope when available. Pending Windows reboot unchanged, do not reboot or re-download model. Previous CUDA acceptance .65 remains historical, no fresh inference test.
- Next: diagnose the exact user runner failure using bounded fixed diagnostics; if code correction needed build new .67 (do not overwrite immutable .66). Recheck real migration and rollback state before any key operation. No arbitrary command execution or permission changes outside owner-approved scope.

---

## 0.18.66 narrow metadata access and native CNG checkpoint — 26.11.2026

- Exact e208f1f0997400dff4659d8d67d04037e46fc159: Edge CI 45702194182 SUCCESS, Windows CI 45702193694 SUCCESS. ALEX 22:18:58 UTC online, .65 installed, main unchanged.
- Root cause confirmed in source: protected Updater parent grants SYSTEM/Admins full control, public subtree grants Users RX. Original-user Get-Acl on parent can fail. Candidate .66 migration now stages a narrowly scoped metadata-only allow ACE (ReadPermissions, ReadAttributes, Traverse; no inheritance) for the already enrolled SID on exactly ProgramData/KTK and ProgramData/KTK/Updater. No access to secrets, child files, directory enumeration or write privileges is granted. Existing untrusted write ACE/owner/reparse or concurrent ACL change causes refusal; rollback uses exact prior DACL only if current DACL is unchanged. No general remote permission tool. This is a proposed access change requiring explicit owner approval BEFORE production deployment. Live permissions not changed. Actual parent DACL may still fail the preflight; native effective limited-user proof remains outstanding.
- Added native Windows CNG fixture using actual Sync-KTKMobileKey.ps1 and an isolated synthetic writer: RSA-3072, non-exportable private key, OAEP SHA-256, wrong context refusal, successful dummy import, consumed key, existing-key refusal. Does not test actual ALEX key ACL or login. Added source regression of narrow grant. CI pending; no merge/release/secret/Windows/Worker changes. Source rollback e208f1f0997400dff4659d8d67d04037e46fc159. Live .65 and Workers unchanged.

---

## Sealed pairing MCP wiring — 25.11.2026

- Source-only cryptography commit ddde2b2ed0ea5044dc112ec0240a9b8f2a4332bc followed by route integration: existing original-user runner, controller, MCP schema and Edge gate now support pairing_prepare and pairing_import. Public RSA parameters only in prepare receipt; import requires exact bounded sealed envelope bound to a one-shot owner confirmation. Native queue retains its 2048-byte request bound. Local import receipt does not claim key sync or live authentication. Added route and runner regression tests. No real secret, token, deployment, Windows or ACL changes.
- New CI and native Windows CNG behavior remain unverified. Actual parent ACL reads are still a known blocker: do not change live permissions or release until resolved. Existing-key migration is not implemented; first-install only. Cloudflare helper is source-only (execute through owner-approved verified adapter, not a public endpoint); connected plugin cannot discover new tools until release and OAuth consent. Source rollback ddde2b2ed0ea5044dc112ec0240a9b8f2a4332bc; live .65 unchanged.

---

## Sealed mobile pairing implementation — 25.11.2026

- Exact preceding fd392fcd8ed6772cc1ab2b0922c115f66a7671f2: Edge CI 45509285833 SUCCESS, Windows CI 45509285814 SUCCESS. ALEX online 21:08:13 UTC, .65 installed; main unchanged. Cloudflare connector WebCrypto secure-random/subtle support verified read-only.
- Added original-user CNG RSA-3072 non-exportable pairing and encrypted import to the existing Sync-KTKMobileKey and protected provisioner. First installation only, refuses existing key; no plaintext in result or command line. Cloudflare helper encrypts with RSA-OAEP/SHA-256, binds pairing ID, checks existing secret twice and returns only sealed envelope. Mocked tests exercise round trip and failure. Not yet wired into MCP operations. No actual secrets, ACLs, Windows or Worker changes.
- Remaining: integrate bounded public pairing envelope and receipts into fixed MCP setup routes; run native CNG test and resolve original-user ancestor read-control requirements without weakening security; owner-authorized first secret write and deployment. Cloudflare helper requires verified disabled exact Worker, current deployment and serialized writes; PUT is not atomic CAS. No live import or authentication proof. New CI pending. Source rollback fd392fcd8ed6772cc1ab2b0922c115f66a7671f2; live .65 and Workers unchanged.

---

## Mobile release read-only package checkpoint — 25.11.2026

- Previous candidate 69c075374d06f97938919c1c6e173a3508f5ce10: Edge CI 45509032177 FAILED only reported recovery gate test (Assert-KTKStaged.ps1 lacked .66); Windows CI 45509032039 still running at inspection. ALEX .65 online at 23:20:18 UTC.
- Added .66 to recovery allowlist, preserved older versions. Fixed original-user runner to use only the existing approved immutable Updater/public/release-0.18.66 code copy instead of the inaccessible Program Files MCP tree. Verifies ACL ownership/no non-trusted write ACEs, reparse paths, version and complete package checksums before fixed actions. Startup accepts only existing installed path or exact .66 release path, requires verified key to register/start; status recognizes both fixed paths. No change to Windows ACLs, permissions, keys, secrets or services; no new public endpoint.
- Remaining live blocker: ability of the original user to read the parent ACLs and release files is not proven. The new check deliberately fails closed if any parent is unreadable or writable by an untrusted principal; do not relax this check to force a successful result. Need native original-user access test and independently authorized key synchronization. Versioned startup path pins .66; a future update must explicitly migrate the task, not silently replace it. New CI pending. Not merged or released. Source rollback 69c075374d06f97938919c1c6e173a3508f5ce10; live .65 and Workers unchanged.

---

## KTK 0.18.66 migration candidate — 25.11.2026

- Previous 8ad1ad2e9bd392b19e686d49776045fb24785220: Windows source/native tests succeeded, both full CI failed at packaging assertion result.fileCount 85 !== 81 (runs 45482713227, 45482713243). Fixed stale expected count (85 ZIP, 83 manifest records). ALEX online 23:16:26 UTC, KTK .65.
- Candidate version .66 in lock, Setup.iss, Windows workflow and version regression test; preserve all historical update gates and introduce unique updater rotation task 066. Sync-only and acceptance gates include .66, so update does not requeue old downloads. Verified installer and existing original-user runner sync now include new runner, runtime dependencies and separate registrar; registrar called only after fixed files staged/verified. Guard existing mobile setup task/port against active migration. Added migration regression.
- IMPORTANT unresolved live prerequisites: existing installed MCP directory ACL explicitly grants SYSTEM/Admins/LocalService, not limited original user; mobile runner/launcher currently refer to installed Program Files package. Protected ProgramData parent ACL also requires verification. Do not treat a passed offline CI as successful live setup. Need a reviewed original-user read-only package access solution that does not grant unrelated rights, and separately authorized key synchronization; do not change live ACL or expose keys through MCP. .66 candidate not ready for production while these are unresolved. OAuth mobile scope requires consent/tool discovery after deployment.
- No merge, release, live Windows, secret, ACL or Worker mutation. Previous .65 remains live. Source rollback base 8ad1ad2e9bd392b19e686d49776045fb24785220. New CI pending.

---

## Mobile setup end-to-end routing checkpoint — 24.11.2026

- Exact previous head f952ca28feb04d45a8432b30ed5155f15d6afb46: Edge CI 45466679311 SUCCESS; Windows CI 45466679419 SUCCESS. ALEX online at 20:35:32 UTC, KTK .65 installed.
- Source wiring added: authenticated loopback Updater status/preview/run routes, native controller+queue integration, Windows MCP mobile_setup_prepare/mobile_setup_run/mobile_setup_job_status, new explicitly consented OAuth qwen:mobile:setup scope and Edge argument checks. Existing grants cannot invoke new operations. Added HTTP, registry, edge regression tests. Added both modules and fixed runner/registrar to staged package, updated fixture manifest counts and runtime dependency copy lists. No live registration, consent grant or deployment.
- Remaining before release: versioned original-user runner migration/registration through verified update; inspect actual read rights of package and protected parent directories, resolve without exporting secret or weakening existing auth; review cross-task concurrency; complete secure key sync, release gates and plugin tool discovery. Do not reuse published .65 tag. New CI not yet confirmed; source-only staged candidate, not a usable live MCP tool. No changes to Windows, secrets or live Workers. Source rollback f952ca28feb04d45a8432b30ed5155f15d6afb46, live .65 and Workers unchanged.

---

## Mobile setup native queue checkpoint — 24.11.2026

- Previous head efa881c334d08e3b8449163adef0a130468587bd: Edge CI 45463000098 SUCCESS; Windows CI 45463000066 FAILED in new registration fixture only (mobile_setup_task_lookup_failed, job 138690357986). ALEX online 19:04:59 UTC, .65.
- Fixed missing-task detection via successful root Task Scheduler enumeration (not localized error ID); retains TASK_CREATE-only registration and existing task validation.
- Added native inspector and fixed protected queue in src/windows/mobile-setup-native.mjs. Checks original user/updater/task identity, bounded request/report, non-reparse paths, protected directory/file ACLs; rechecks exact published attempt before fixed schtasks /run. No arbitrary command or credentials. Queue failure leaves expiring request, never reports successful launch. Added six tests including Windows PowerShell parser and mocked queue/inspection.
- Native adapter not yet wired to updater, MCP or release package. Needs real Windows ACL/access verification: existing ProgramData KTK parent and installed package rights may prevent original-user reads. No relaxation or change of live ACLs. Current CI pending. Next: updater routes, registry and edge authorization, package/version gates, secure key sync and real acceptance.
- Source rollback base efa881c334d08e3b8449163adef0a130468587bd. Live .65 and both Workers unchanged; no task/secret/GPU changes.

---

## Mobile setup native registration checkpoint — 24.11.2026

- Exact previous head cf8a18d649742c6a99f9fa6a57abf0d054bb6b5f: Windows CI 45460794544 and Edge CI 45460794421 SUCCESS. ALEX online 18:44:46 UTC, KTK 0.18.65.
- Added scripts/Register-KTKMobileSetup.ps1, separate fixed demand-only original-user task bound to enrolled KTKQwenUserUpdater SID, node, path and owner marker. Requires original owner or SYSTEM installer. CheckOnly inspects without creation. Refuses foreign/existing misconfigured/busy task; TASK_CREATE only; no triggers, automatic launch, password, key creation or GPU. Native CI fixture registers only fake actions, checks read-only inspection, wrong action refusal, idempotency and no execution. Native tests not yet run on this head.
- Registration helper remains source-only, not yet copied/registered by installer/updater. Next: trusted native task inspection and fixed protected queue; wire updater routes, MCP and Cloudflare; include package/installer/sync version gates and credential pairing. Do not assume Windows runner protected directory ACLs before native verification; previous mock CI is not live proof.
- No new production release, Windows/task/secret changes or GPU tests. Current Windows rollback base .65 and Worker versions unchanged. Source rollback base cf8a18d649742c6a99f9fa6a57abf0d054bb6b5f.

---

## Mobile setup control-plane checkpoint — 24.11.2026

- Previous exact head be71de7d3ab43c25d9ca204378d04b7beaa00604: Windows CI 45453759814 SUCCESS; Edge CI 45453759763 SUCCESS. ALEX online at 18:31:36 UTC, installed KTK 0.18.65 / MCP 0.15.2.
- Added src/windows/mobile-setup-remote.mjs: fixed-operation and confirmation validation, single-use operation-bound plans, fresh task readiness checks, serialized dispatch, exact job contract, bounded receipt normalization by attempt/action/timestamp. Distinguishes queued/running/reported/expired/unknown; start_requested is not proof of working listener. Seven offline tests added and native Windows workflow updated.
- Controller uses injectable native adapters and defaults to fail closed. Native Task Scheduler registration, trusted inspection, protected queue, updater routes, MCP/edge scope wiring and packaging/release integration remain. Sync credential/pairing is outstanding. No production changes, no key/ACL edits, no GPU.
- Source rollback base be71de7d3ab43c25d9ca204378d04b7beaa00604; live Windows .65 and existing Workers unchanged. New commit CI must be checked.

---

## Mobile setup original-user runner checkpoint — 24.11.2026

- Previous exact-head b8ae078cb504 Windows CI 45453017941 and Edge CI 45453017721 SUCCESS. ALEX 17:52:48 UTC online, KTK .65 installed, MCP ready.
- Added source-only dedicated Run-KTKMobileSetup.mjs with fixed inspect_key/provision_key/start_listener actions; validates expiry and request shape, original limited user, protected updater job ACL and non-reparse paths, package integrity, consumes attempt before mutation, verifies existing key instead of overwriting, uses fixed installed scripts. No sync token or secret enters request/receipt; listener start_requested is not proof of readiness. No GPU/download. Existing CUDA/installer tasks unchanged.
- Six new offline regression tests, included in npm test and native Windows CI. Not yet run on live ALEX. Runner is intentionally NOT registered/packaged or callable remotely until controller, protected updater queue, task registration and versioned release gates are integrated. Key sync still needs separately authorized safe credential provisioning or reviewed pairing flow. No production changes; prior live Windows .65 and Workers remain intact.

---

## MCP mobile setup tools — source checkpoint 24.11.2026

- Added the read-only mobile_setup_status tool to the Windows registry and Cloudflare read scope, with a fixed zero-argument PowerShell query. Reports package file presence (NOT integrity), scheduled-task state/configuration shape (NOT original-user trust), and port 18767 bind state (NOT process identity). Never reads a key or starts anything. Unavailable observations remain unknown. Added registry, static-query and gateway regressions; updated exact tool-list fixtures.
- This is the first implementation step, not installed or deployed. New production release/version must be assigned only after the complete tool set is implemented and verified. Current ALEX remains 0.18.65, MCP deployment 8509dde5-bf9c-43a6-b1ae-e0608d50bcba, mobile Worker 7ee69880-4b03-4361-ad8f-5c77d4b44633 disabled for external access.
- Remaining write tools must use a dedicated, fixed original-user workflow with separately authenticated authorization, no arbitrary scripts/paths/credentials in MCP arguments or output. Reuse installed provision/sync/startup scripts, not the CUDA acceptance or model installer jobs for unrelated operations. Key sync still requires a securely provided scoped Cloudflare credential or a deliberately designed, reviewed pairing protocol; do not assume the current service has that credential. Do not register/start arbitrary scheduled tasks via an elevated remote shell. Add native tests and fresh release/rollback checks before deployment.
- New status tool CI pending; no live ALEX tests of it, no current key/ACL/port confirmation, no secret changes or GPU load.

---

## Следующая операция — original-user pairing (24.11.2026)

Read-only перепроверка 17:29:50 UTC: ALEX online, KTK 0.18.65 installed; Tunnel healthy (4 connections). Mobile Worker существует, общий ключ отсутствует, workers.dev и previews отключены. Доступные MCP операции не поддерживают запуск установленных mobile provisioning scripts. Не требуется новый пакет или повторная загрузка модели.

В исходном интерактивном сеансе пользователя ALEX открыть обычный Windows PowerShell (НЕ Run as administrator). Имеющийся токен Cloudflare с Workers Scripts Write только для Qwen account вводится непосредственно в защищённый prompt Sync, не в чат/Git. Если токена нет, владелец должен отдельно создать/предоставить его через штатные средства Cloudflare. Не переиспользовать gateway key и не заменять уже существующий mobile key.

```powershell
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:ProgramFiles 'KTK\QwenMCP'
$manifest = Get-Content -LiteralPath (Join-Path $root 'MANIFEST.json') -Raw | ConvertFrom-Json
if ($manifest.package_version -cne '0.18.65') { throw 'unexpected_package_version' }
& (Join-Path $root 'Verify-KTKPackage.ps1')
$key = & (Join-Path $root 'Provision-KTKMobileKey.ps1') -CheckOnly
if ($key -ceq 'KTK_MOBILE_KEY_ABSENT') {
    & (Join-Path $root 'Provision-KTKMobileKey.ps1') -Create
} elseif ($key -cne 'KTK_MOBILE_KEY_VERIFIED') {
    throw 'mobile_key_unverified'
}
& (Join-Path $root 'Sync-KTKMobileKey.ps1') -CheckOnly
& (Join-Path $root 'Sync-KTKMobileKey.ps1') -Sync
& (Join-Path $root 'Configure-KTKMobileStartup.ps1') -CheckOnly
& (Join-Path $root 'Configure-KTKMobileStartup.ps1') -Register -Start
Get-ScheduledTask -TaskName KTKQwenMobilePanel | Select-Object TaskName, State
Get-NetTCPConnection -State Listen -LocalPort 18767 -ErrorAction SilentlyContinue |
    Select-Object LocalAddress, LocalPort, OwningProcess

```

Ожидается KTK_MOBILE_KEY_SYNCED, KTK_MOBILE_STARTUP_CONFIGURED_NO_MODEL_LOAD и listener на 127.0.0.1:18767. Если Sync отказывает после уже успешной синхронизации, не перезаписывать секрет: проверить его наличие в Worker отдельно и продолжить со startup после подтверждения. Любая другая ошибка — остановить последовательность, не обходить ACL/Medium Integrity/Package SHA. Статусы не доказательство GPU inference.

После успешного выполнения проверить Worker secret metadata (без значения), настройки Access и фактический listener. Только затем включить protected workers.dev, previews оставить выключенными. Проверить неавторизованный запрос и реальный вход iPhone. Команды выше проверены по каноническому исходнику .65, но на ALEX ещё НЕ исполнены. Все production версии прежние; откат mobile ingress — workers.dev=false/previews=false. Ничего не изменено в Windows, ключах или службах этим checkpoint.

---

## Актуальная контрольная точка — 24.11.2026 17:22 UTC

- ALEX ONLINE: admin_status 17:20:41 UTC подтверждает KTK 0.18.65 installed, MCP ready, Windows service running. Tunnel healthy, 4 connections. update_status: updated 23.11 22:21:17 UTC; updater rotation и original-user runner sync .65 подтверждены.
- Историческая реальная CUDA-приёмка уже после .65: attempt 88bf5aa87b3b87cd87fe3ee646349f9e, 23.11 22:25:49 UTC, status passed / verified_and_stopped, inference_verified:true, 6 asset SHA-256 verified, Strata 0.1.63 cuda13, два непустых ответа и выгрузки. GPU RTX 3090 Ti, 23270/24564 и 23238/24564 MiB, RAM 50.9 GiB. Кириллица второго ответа в отчёте отображена с ошибкой кодировки; не считать восстановленный текст новым результатом. independent_verification:false; максимальный контекст 262144 не подтверждён.
- Сегодня original-user installation status сообщает local_ai_job_invalid_or_expired (16:38:44 UTC), загрузка модели unknown. Все три KTK-службы Running/Automatic, Strata process list empty; RAM used 14.99%, NVIDIA telemetry unavailable (nvidia_internal_driver_error). Windows pending_reboot=true; reboot/repair/download не запускались. Не считать stale job доказательством удаления модели; не перезаписывать успешную CUDA-приёмку.
- GitHub main 8cb52e6381233fa9640f07fc3fa9959f6a24fb6a, PR #145 и #146 merged; Windows/Edge CI success, immutable release .65 published. Source mobile worker blob 2a19a92a33e4a208e6dabd787c470d9f07c17573.
- Создан отдельный Worker qwen125b-mobile из указанного source. Deployment fc05e7bc-9d2c-4439-a2bb-5c69f58a0104, version 7ee69880-4b03-4361-ad8f-5c77d4b44633 (100%), 24.11 17:22:30 UTC. VPC binding QWEN_MOBILE_ORIGIN → 01a20a62-35f4-77f1-82f8-75ccfc2b5e6d; AUD/team/owner bindings взяты из ранее созданной owner-only Access конфигурации. Проверены одна allow policy / один email, без изменения Access. workers.dev=false, previews_enabled=false, QWEN_MOBILE_SHARED_KEY отсутствует; это закрытая подготовленная выкладка, не работающий сайт.
- Existing MCP deployment 7f4f1e3d-dd07-4a63-83f4-3d1ddbaca495, version 8509dde5-bf9c-43a6-b1ae-e0608d50bcba (100%) НЕ менялся. Новый mobile Worker не имел предыдущей версии; безопасное состояние отката: оставить workers.dev и previews выключенными; не трогать MCP.
- Следующий конкретный шаг: выполнить из оригинальной medium-integrity Windows сессии установленные Provision-KTKMobileKey.ps1 (сначала check-only; создать только если отсутствует), Sync-KTKMobileKey.ps1 (проверить, затем подтверждённая передача ключа в отдельный Worker без вывода секрета), Configure-KTKMobileStartup.ps1 (проверить; затем register/start). Проверить целостность установленного пакета, ACL и task, отсутствие auto-load. Доступные Qwen MCP tools не предоставляют вызов этих конкретных mobile scripts; не использовать произвольный remote execution или обход согласия. После безопасного pairing и проверки owner-only Access/JWT включить workers.dev, previews оставить выключенными. Реальный iPhone тест и отдельная актуальная проверка контекста остаются обязательными.
- Ключи/права доступа на ALEX не изменялись, новая GPU генерация не запускалась. Прямое подключение к Windows подтверждено только доступными read-only MCP статусами; фактический mobile listener ещё не проверен.

---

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
- Мобильные исходники включены в отдельный **тестовый кандидат KTK `0.18.65`**: `runtime/mobile-chat-origin.mjs`, `runtime/mobile-panel/launcher.mjs`, `Provision-KTKMobileKey.ps1`, `Start-KTKMobileChat.cmd` (исключительно ручной запуск). Тесты ожидают 78 файлов ZIP / 76 записей MANIFEST и SHA-256 каждого файла. Не содержит секретов, не создаёт службу, не запускает GPU.
- `config/wrangler-mobile.example.json` закрыт по умолчанию: `workers_dev:false`, `preview_urls:false`, без VPC и секретов. **Не развернут**.

## Проверено
- `0.18.65` и обновлённые строгие gate-списки для updater/recovery/installer зарегистрированы только в GitHub PR #145. Отдельный тест `src/packaging/mobile-candidate-version.test.mjs` проверяет номер и изоляцию запуска.
- Ранее Edge CI для исполняемого HEAD `cec1a5b90f2273873cb0028d4ff0ebbe30663a26`: **SUCCESS** (run `45257688017`); Windows run `45257687750` при записи документа ещё не был подтверждён. Обязательно проверить оба CI на фактическом последнем HEAD PR перед любым следующим этапом. Следующие документационные коммиты не равны новой прошедшей проверке.
- Read-only ALEX MCP 23.11.2026 20:02 UTC: KTK `0.18.64`, служба running, MCP ready. Состояние загрузки GPU не подтверждено.
- Cloudflare до работ: старый MCP Worker v63, Qwen Tunnel healthy; отдельные Qwen mobile Worker и Access app не создавались.

## Что осталось
1. Новый **неустановленный** тестовый кандидат `0.18.65` уже сформирован из исходника. Осталось оформить безопасный способ размещения этого кода под original-user на ALEX, отдельную проверку ключа и предоставления полномочий только после конкретного разрешения. `0.18.65` **не** установлен, сервер iPhone не запущен.
2. Проверить создание и права ключа на настоящем ALEX; обеспечить секретный канал установки того же ключа в **отдельный** Cloudflare Worker с ротацией и отзывом. Не писать секреты в Git, CI, чат или логи.
3. Создать только после отдельного согласия владельца Access owner-only + новый VPC Service для порта `18767` + отдельный Worker, не меняя MCP `8765`.
4. Реальный Safari iPhone end-to-end: авторизация, создание чата, явные load/generate/unload, история, длинный ответ, отказ без Access. GPU-приёмка отдельно согласуется.

## Версия и откат
- **Ничего не выкладывали.** Production ALEX остаётся KTK `0.18.64`. Для исходников PR #145 откат = закрыть draft без слияния; рабочий `main` остаётся `eecef8f2...`.
- Последний записанный Cloudflare MCP Worker v63 `1842f7f0-2d8b-446d-ba65-e59fd4275a06`; предыдущая v62 `441cdf85-9dfa-4778-a7f2-4fa561da507a`. На Cloudflare ничего не выкладывали.
- Не запускать GPU/службы и не менять live Access, Worker, секреты или Windows без отдельного конкретного разрешения.

## Audit checkpoint 2026-11-23 (not deployed)
- Fresh GitHub main eecef8f2 and PR #145 bbab9bc2 inspected. Fresh ALEX admin_status: installed 0.18.64, service running; historical acceptance reports CUDA engine 0.1.63, RTX 3090 Ti, ~22550 MiB VRAM / 44.8-45 GiB RAM. These are historical values, not a new benchmark.
- Removed app quotas: 20 chats, 80 stored messages, 40 submitted messages, 16384 input characters, 80000 context characters, 1M restored answer characters, 128 KiB body cap, 900-second generation abort. Complete messages pass unchanged; no hidden system message added.
- Real shipped browser-script regression exercises 102 chats, 2002 messages, >1M-character output and whitespace-preserving input. Adapter/controller/transport tests pass in isolation. Synthetic tests are NOT live inference evidence.
- Full local suite attempted: Windows symlink privilege failures (EPERM). Do not claim full suite success until privileged/CI run is checked.
- Pinned upstream v0.2.17 docs and server.py inspected: omitted/0/-1 output budget means remaining context; answer_room defaults true and repeat_stop_tokens defaults 256. These engine defaults still need explicit freedom-profile configuration and tests. Current 32768 runtime context is NOT established as hardware maximum.
- Still outstanding: durable server history, recoverable streaming/manual stop, supported parameter UI, effective template/config audit, context tuning, secure key synchronization and production authorization, actual iPhone acceptance. No production/ACL/secret/GPU changes made.

## Durable-generation checkpoint (source-only)
- Added encrypted AES-256-GCM SQLite history and generation chunks (HKDF purpose-specific key from protected mobile origin key), FULL synchronous WAL, optimistic history revisions, durable idempotent generation request IDs, manual AbortController stop and partial-output recovery after origin restart. Launcher supplies original-user mobile-history.sqlite. Preserve the original mobile key with backups: rotating it without re-encryption makes the encrypted history unreadable.
- Strata adapter reads real SSE protocol, preserves Unicode across arbitrary byte splits, passes numeric supported inference parameters unchanged, preserves reasoning separately and has no application generation timer.
- Access-mode UI now loads/saves server history, polls recoverable job output, offers stop, search, copy and safe basic Markdown/code display, and exposes supported per-request parameters as JSON. This is incremental polling over short HTTP requests, not yet browser SSE. It does not depend on a single long-lived browser connection. Local bearer-mode history remains browser-local.
- Source tests pass for encrypted SQLite reopen/rollback, 1001 chats/2002 messages, exact split-Unicode SSE, actual loopback HTTP job recovery/manual stop/retry and unchanged text. They use synthetic engine responses and do not prove GPU/iPhone operation.
- Packaging now includes mobile-chat-store.mjs (79 ZIP files / 77 MANIFEST entries). Native Windows CI includes its tests. Candidate remains unpublished 0.18.65; ALEX remains 0.18.64.
- Fresh Cloudflare read-only inventory: only qwen125b-mcp exists; no mobile Worker or mobile Access app; only VPC service ktk-qwen125b-mcp-origin port 8765 (01a1f103-bc58-78c2-97ef-91331e10775e). Existing tunnel b49f90d5-3f8a-4aca-aeaf-c44c563b215c is healthy. No infrastructure changes made.
- Outstanding: freedom-profile engine defaults and context/KV/runtime controls; effective template audit; secure key synchronization; provisioned original-user restart mechanism; real benchmarks and iPhone QA; tested production rollback. No claim of complete installation.

## Freedom / streaming / provisioning checkpoint (2026-11-23)
- Owner explicitly authorized installation, protected-access configuration and real GPU acceptance in chat: "Продолжай , даю все разрешение". Previous no-deploy notes describe earlier authorization; current production work is authorized within this project.
- Latest committed base 99169d683cfd348da52fc9ce88049464eccc6a32 passed Windows 45267453578 and Edge 45267453345. This checkpoint contains new executable changes and requires fresh CI before rollout.
- Mobile profile explicitly requests max_tokens=-1 and disables answer_room, repeat_stop_tokens, reasoning budgets/recovery, tool-call rewriting and fit_max_tokens. Owner can set supported numeric sampling values and runtime context/KV/CPU-expert settings through JSON fields. Default candidate context is trained 262144 with int8 KV streaming; stable maximum on ALEX is NOT yet measured. No alternate model/backend is selected.
- Effective /props inspection exposes actual chat template, active context, generation defaults and non-path runtime flags, with no API keys/environment. Model reasoning and engine timing/usage are retained separately. UI reports only engine-provided decode speed, not a guessed rate from characters.
- Browser SSE now supplies incremental deltas plus 15s heartbeat; EventSource reconnect and short-request polling fallback recover durable output. Dropping SSE does not cancel compute. Native loopback HTTP regression verifies this and manual stop/reopen/idempotent retry. Anti-replay state also survives process restart.
- Added Sync-KTKMobileKey.ps1: read-only by default; explicit Sync accepts a SecureString token and transfers the ACL-verified local key to ONLY qwen125b-mobile in the fixed Qwen account, over Cloudflare HTTPS, without printing headers/body/key. Existing secret is never overwritten. Rotation still needs a separate history re-encryption workflow.
- Added Configure-KTKMobileStartup.ps1: read-only by default; explicit Register/Start creates an original-user Limited Interactive task, one instance, no execution time limit, restart on failure, no automatic model load. Explicit Remove unregisters only its verified task; it does not stop a running listener. These scripts have NOT run on ALEX yet.
- Staged ZIP now 81 files / 79 MANIFEST entries. Native PowerShell parsing includes the new scripts. Local targeted tests: 34 passed; full Windows-local suite has environmental symlink/zip/PATH-case and Linux /tmp assumptions, so rely on fresh Ubuntu+native Windows CI rather than claiming local full success.
- Isolated browser preview uses a synthetic engine at 127.0.0.1:18768 (not a production model). CUA stopped before page inspection because it could not establish Chrome's current URL for its policy. No iPhone or real browser UI acceptance claimed.
- Fresh ALEX 21:36 UTC: installed 0.18.64, service running, MCP ready. CUDA acceptance prepare returned plan f79451f767ba73ffb627d2ab49fbf664; acceptance_run was denied/unavailable with INVALID_ARGUMENT. Read status before retrying or claiming a GPU test started. Do not bypass the restricted MCP with arbitrary remote commands.
- Next: commit/push this checkpoint; fresh CI; inspect current PR/main/release state; merge/publish verified 0.18.65 only after success; provision the separate protected mobile infrastructure; use the authenticated updater catalog for ALEX. Existing MCP identity/keys and model weights must be preserved.

## Authorized live progress 2026-11-23 21:55 UTC
- PR #145 merged as d36d1e61c5ccf33a64cbc89ad6501d4556bcf85e after exact-head Windows 45273240554 and Edge 45273240464 SUCCESS. Main Edge 45273669161 SUCCESS. Verified release workflow 45273669531 SUCCESS published immutable ktk-update-v0.18.65.
- Published outer bundle KTK-Update-0.18.65.zip SHA256 d88a8da9a1fdd0a13cddd3e8d44936b2dc181f9730d8e82a4b2fae5f27569c6b; source target d36d1e61. It is not yet installed on ALEX.
- Created distinct VPC service 01a20a62-35f4-77f1-82f8-75ccfc2b5e6d (ktk-qwen125b-mobile-origin, 127.0.0.1:18767, existing healthy tunnel). Existing MCP VPC service/port unchanged.
- Created Access application 6c31d762-07a9-4ba3-a837-8c82ad011e6e for qwen125b-mobile.vl-ktk.workers.dev; owner email only; AUD dd460831c3c70d991107d2ce9eb8d8495cbc95b4fc194fb36414e4c6d6fb2b76; team proud-field-2403.cloudflareaccess.com. Worker not yet published/enabled; no claim of usable mobile URL.
- Attempt to append .65 to existing plaintext release binding was rejected HTTP400/code10054: >5.1kB text binding limit. No old releases deleted. Preparing numbered QWEN_UPDATE_RELEASES_JSON_2 etc shards, preserving all earlier approvals and rejecting conflicting duplicate versions. Focused Miniflare scope/catalog tests pass (2/2).
- Pre-change MCP rollback Worker version 1842f7f0-2d8b-446d-ba65-e59fd4275a06, deployment 9fb95461-f9f5-44b9-a92c-b2a46c291021. OAuth/device/secret bindings must be inherited unchanged during rollout.
