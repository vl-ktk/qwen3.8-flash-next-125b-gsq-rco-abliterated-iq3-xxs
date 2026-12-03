# Qwen 125B — текущий план приёмки ALEX

## Мобильная приёмка — 02.12.2026

- [x] iPhone открыл защищённый чат и отправил команду загрузки до ALEX.
- [x] Найдено несовпадение параметров установщика и CUDA-движка Strata. Кандидат 0.18.73 переводит настройку KV в нативный параметр и сохраняет предыдущий профиль.
- [x] Windows и Edge CI прошли. Владелец разрешил выкладку. Выпуск 0.18.73 проверен и добавлен в каталог MCP.
- [x] Проверен и опубликован .74. Реальное обновление остановилось при регистрации задачи, прежняя панель и версия .72 восстановлены.
- [x] Проверить .75 под LocalSystem, согласовать выкладку и установить .75 на ALEX. Квитанции MCP, original-user runner и resident updater сверены.
- [x] Проверить .76 в связке LocalSystem → original-user Limited, согласовать выкладку и установить на ALEX. Версии MCP, user runner и resident updater подтверждены.
- [x] Запустить listener из исходной учётной записи. Связанная квитанция Windows с кодом 0 и отдельная проверка порта 18767 подтверждены.
- [x] Владелец получил ответ модели в Safari после ручной загрузки.
- [ ] Установить согласованный выпуск с исправленной раскладкой и проверить отображение на настоящем iPhone. Затем проверить остановку, открытие истории, выгрузку и повторную загрузку. Подробности в `src/windows/mobile-panel/HANDOFF.md`.

Обновлено 22.11.2026. Фактическая готовность определяется конечными отчётами настоящего ПК. История, версии, SHA-256 и откаты — в HANDOFF.md; прежние пункты сохранены в Git.

## Подтверждённое состояние

- [x] PR #104/#105 интегрированы через #106: достоверный отчёт original-user repair читается, этапы ошибок разделены.
- [x] Совместимость physical Strata terminal/0.1.63 вместо штатного current junction исправлена #108; CDN redirect — #111.
- [x] Strata 0.2.17 и signed CUDA engine inventory прошли подготовку в исходной учётной записи.
- [x] Repair df65604875f01dbcabccc5e55126566b завершён 15:20:20 UTC: completed/files_prepared_no_inference; проверены шесть закреплённых файлов, 76,966,598,276 байт, native pack собран. Повторная загрузка не нужна.
- [x] Ручной контроллер и русская панель #107 интегрированы в #113, отдельная WIP #88 не переписана. Порты: Strata 18764, Updater 18765, chat 18766.
- [x] .45 установила user panel/helper и demand-only задачу KTKQwenCUDAAcceptance без triggers. Никакого запуска модели при обновлении.
- [x] .46 из #114 исправила canonical SYSTEM SID для всех служебных rotations. Native Windows 6/6, Edge и release 3/3 SUCCESS; ZIP/source/72 файла проверены.
- [x] ALEX подтвердил MCP .46 updated 15:36:18 UTC и resident Updater .46 upgraded 15:36:22 UTC; три службы работают. Worker v46 активен, код идентичен v45, остальные bindings сохранены.
- [x] Штатно обновлён tools/list существующего Qwen 125 ktk: acceptance prepare/run/status доступны без смены секретов/OAuth.
- [x] Первая отдельно подтверждённая попытка ce478475506e964dff219b3ed8dfc703 принята, затем trusted task Ready/not_reported. Это проверенный отрицательный результат, не генерация.
- [x] Локально настоящим Windows PowerShell 5.1 воспроизведён дефект BOM owner.json до первого receipt; исправление .47 и 28 целевых тестов подготовлены.

## Следующие действия по порядку

- [x] .47 из #115: Windows 6/6, Edge и release 3/3 SUCCESS; exact head/source и ZIP/72 файла проверены, Worker v47 активен. Rollback .46/v46 сохранён.
- [x] ALEX подтвердил .47 MCP updated, user_runner_synced и resident Updater upgraded; модель/repair обновлением не запускались.
- [x] Владелец передал новую одноразовую фразу. Попытка 99444684e8fbe508500bf3f53b24a130, 15:52:01 UTC: Running/rehashing_six_pinned_assets с matching report. Исходный SID/Limited gate пройден; queued/rehash не считать GPU-успехом.
- [x] Попытка 99444684… прошла fresh rehash шести файлов и signed CUDA inventory, затем завершилась failed/initial_cuda_test 15:53:11 UTC: sc117_runtime_start_unconfirmed_manual_attention_required. Это отрицательная приёмка.
- [x] .48: Windows 6/6, Edge/release SUCCESS; ZIP/72 файла проверены, Worker v48, MCP/Updater .48 на ALEX. User helper .47 сохранён. SYSTEM runtime diagnostic unavailable; это не причина и не GPU PASS.
- [x] .49: Windows/Edge CI, проверенный выпуск, установка на ALEX и Worker v49; read-only `local_ai_runtime_diagnostics` завершилась `diagnosed` с matching attempt `c9ea4b5abada06d478ac7c0d0ae4809d`. `runtime_status` stopped, `serve_plan` ok, `components_verify` ok/exit 0. Журнал показывает Python traceback, но не его тип; старый regex ложноположительно отметил `component_integrity_failed` из-за слова `integrity`. GPU/inference не запускались.
- [x] Кандидат **0.18.50**, PR #120: узкий regex отказа integrity, безопасные категории Python exception в ограниченных логах. Native Windows CI **6/6 SUCCESS** (run 45047798918), Edge **SUCCESS** (run 45047798912), тестовый ZIP/Setup.exe собраны. Это только CI artifacts, не подписанный релиз и не установка на ALEX.
- [x] **0.18.50 выложена и установлена** по разрешению владельца: `main` 3524bac9, release 45048820515 3/3, оба ZIP SHA-256 и MANIFEST проверены; Worker v50 `3041feab-7394-47af-8a27-5e8a10095493` (6 остальных binding без изменений; откат v49), PC .50/user_runner_synced/resident_updater_upgraded, 3 KTK службы Running/Automatic.
- [x] Read-only original-user diagnostic `4d1f4cf0fbc3e9d537820ac9f79e5c8c`: `diagnosed`, `runtime_status=stopped`, `serve_plan=ok`, `components_verify=ok`, **никакой component_integrity_failed**; в старом логе `python_traceback` + `parent_exit_cleanup`, но тип Python exception не распознан. Это **не** запуск CUDA, а stopped только observed.
- [x] Подготовлен **source-only** (пока не выпущенный) read-only классификатор последнего Python exception в фиксированных host/server логах: только allowlist enum, без текста исключения, путей, ключей, старта GPU. Local `npm test` 303 PASS/2 SKIP, `check:local-ai` PASS.
- [x] Отдельное разрешение владельца на выпуск 0.18.51 получено; новая no-inference диагностика на ALEX выполнена, без GPU.
- [x] Классификатор PR #122 merged `b29290f`: Windows CI 6/6 SUCCESS (45051143069), Edge SUCCESS (45051143139), только код — PC остаётся .50.
- [x] **0.18.51 выпущена и установлена**: PR #123/main 9d5d7474, native Windows CI 6/6, Edge SUCCESS, release 45053777690 3/3; проверенный релизный ZIP SHA-256 `71decec2b8e4f046b79268582e61f7b213fcdce7df13078382b716c7a8110b82`. Worker v51 `62e05f10-9827-40ec-af85-41b178b3a093`/100%, откат Worker v50. ALEX .51/MCP ready/resident updater upgraded/user runner synced, три службы Running/Automatic.
- [x] Original-user диагностика .51 `61486b81d3d70016da1d829eda3aabc2`: `runtime_status=stopped/ok`, `serve_plan=ok`, `components_verify=ok`; фиксированные логи: host exception `none`, server exception `unclassified`, `python_traceback`/`parent_exit_cleanup`. **Точный Python exception не установлен**; GPU/inference и локальный HTTP чат не проверены, stopped не independently verified.
- [x] Read-only классификатор .52: source [#125](https://github.com/vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs/pull/125), release [#126](https://github.com/vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs/pull/126), Windows CI 6/6 и Edge SUCCESS, release 45057534795 3/3; outer/inner SHA-256 и 72 файла/3 executables проверены. Worker v52 `f207ddeb-02ed-4dfc-b2ab-b55f68986973`/100%, ALEX Windows .52, original-user helper .52, resident updater .52, три службы Running/Automatic.
- [x] Original-user read-only diagnostic .52 `e6559e30969ec36bd7903b14dafa0268`: команды `runtime_status`, `serve_plan`, `components_verify` успешны; старый Python traceback всё ещё `unclassified` (лог 15:53Z), нового GPU-запуска не было.
- [x] GPU диагностика .52 выявила конкретный `nvidia-smi` exit **255** (`other/internal driver error` по NVIDIA), Windows RTX 3090 Ti и driver metadata `32.0.16.1088`, но VRAM/CUDA пока не проверены; Windows требует reboot по трём старым маркерам. **Не объявлять драйвер доказанно повреждённым.**
- [x] Возобновление 20:35 UTC: main/ПК сверены, ALEX .52, новый no-inference diagnostic fb5e513…: runtime_status=stopped, serve_plan/components_verify=ok. Инструмент доступен в этом чате.
- [x] Воспроизведён CRLF-дефект exception parser .52 на настоящем PS5.1; исправление .53 и regression PASS.
- [x] .53/#128: Windows 6/6, Edge, release 3/3, exact ZIP/source/72 files проверены; ALEX MCP/user helper/Updater .53, Worker53. Diagnostic e59c23… указывает strata_server:924 — pinned source raises EngineDied при выходе native engine до READY.
- [x] .54/#129: Windows6/6, Edge/release3/3, exact ZIP/72files; ALEX .54, Worker54. Original-user diagnostic 2be5d0…: engine_died, strata_server:924, engine exit2.
- [x] .55/#130: обязательные native IQ spec2/prefill256/explicit MTP, exact-template migration с backup. Windows CI6/6 (полный inference suite), Edge/release3/3, exact ZIP/source/72 files; ALEX updated/synced/Updater .55, Worker55, 3 службы Running.
- [x] Original-user diagnostic 9ee6ad… 21:18:12Z: stopped/CLI/components ok; исторический native exit2, engine_died; сообщение native IQ requirement НЕ найдено в этом фрагменте. Причина как фактическое сообщение не доказана.
- [x] Fresh owner nonce .55 получен, attempt798303… прошла rehash6/inventory, затем **FAILED initial_cuda_test 21:24:21Z**, снова native exit2/EngineDied. Ни generation, ни chat cycles.
- [x] После failed original-user diagnostic391821…: stopped/status/serve-plan/components ok, новая дата log21:24Z. Не считать .55 успешным startup fix.
- [x] .56/#132: Windows6/6, Edge/release3/3, exact archive/source/72files; ALEX updated/synced/Updater.56, Worker56. Diagnostic611d98…: latest native log2463bytes, spec2/prefill256 подтверждены, но native error пока вне classifier.
- [x] .57/#133: Windows6/6, Edge/release3/3, actual hashes/72files; ALEX.57/Worker57. Diagnostic0e13e… установил resident expert profile requirement (native markers/known flags); pinned generate.cpp4696 return2 при отсутствии --expert-profile.
- [ ] .58: добавить уже имеющийся shipped Strata profile (196632bytes/pinnedSHA/48x512), exact .55-template migration с отдельным backup в обоих adapter; CI/release/install → read-only source-profile verification/exact old signature → fresh owner CUDA nonce и реальные ответы/два panel cycles.
- [ ] NVIDIA exit255 и pending reboot учитывать как metadata, не считать доказанной причиной/обязательным reboot. Драйвер/Windows не менять без конкретного основания и отдельного разрешения.
- [ ] По фактам устранить startup failure, затем новый отдельно подтверждённый настоящий CUDA-ответ и остановка.
- [ ] Подтвердить два настоящих локальных HTTP-цикла панели: загрузка → вопрос → непустой ответ → выгрузка → повтор. Сохранить actual answers, время, stopped, доступную RAM/VRAM telemetry.
- [ ] Независимо проверить завершение своего runtime после теста. Исторический user-task report остаётся independent_verification:false и сам не доказывает текущее состояние GPU.
- [ ] Проверить визуальный сценарий панели в исходной интерактивной сессии ALEX. Ручной запуск: %LOCALAPPDATA%\KTK\UserUpdater\Start-KTKLocalChat.cmd; открытие панели оставляет модель unloaded. Использовать только напечатанный локальный URL с session fragment.
- [ ] Только после локального успеха подготовить отдельный Cloudflare Tunnel + Access с owner allowlist и проверкой Access на origin. Strata/18764 напрямую в интернет не открывать. Телефон не объявлять работающим до настоящей проверки.
- [ ] Обновить HANDOFF и фактические версии/PR/CI/откат; завершение — пользователь действительно общается через локальный чат с ручными кнопками загрузки/выгрузки.

## Неизменные ограничения

Никаких startup/logon triggers для модели. Status, repair, update и обычная отправка при unloaded не загружают её. Не менять игры, чужие процессы, Windows, секреты; не перезагружать ПК. Сохранять model files/partials и SHA-256/подпись/ownership/inference gates. Ошибка nvidia-smi в LocalService не блокирует подготовку: fallback уже действует; настоящая CUDA-генерация обязательна.

Панель работает напрямую с локальной Qwen, без участия ChatGPT в обычной генерации. Она ограничена loopback Host/Origin, session bearer и CSP; unload дренирует активный ответ, останавливает только свой runtime и не удаляет модель с SSD. Тесты с имитацией движка и Windows CI не подменяют проверку GPU ALEX.
