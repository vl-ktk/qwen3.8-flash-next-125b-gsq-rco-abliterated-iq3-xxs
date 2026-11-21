# HANDOFF — 21.11.2026 21:02 UTC: 0.18.38 на ПК, KTK работает, SYSTEM rotation ОТКЛОНЕНА

**Источник:** GitHub main, исправление PR #100 code commit `7728a66b9ca228bdecb79b35496ae2528472c8dc`, Git rollback к `0efc5d610fe36cb80047bc4645d98e19de285e72` (.37 с предыдущим HANDOFF). **Проверено:** 261/261 локально, Windows PR CI 6/6, Edge PASS, GitHub release CI 3/3. Релиз `ktk-update-v0.18.38` ZIP SHA-256 `01d80c722535e9c126e1b7e1c3834e62ce1d7a53f22710baccc45c4fd5c5fbec`, тестовый неподписанный EXE SHA `4a8184407039b3c52292076ecb517061c08dd358eb27cea03ad7ac1e4ad62c6f`.

**Cloudflare:** Worker `qwen125b-mcp` активная версия `7d4365f2-7a6c-4ff3-8fe4-b97b5d14b318`, deployment `0066e06f-0c7e-4eda-9fdf-1ce2c3c9cc90`, 100%, все 7 bindings сохранены, в каталоге 18 версий. Worker rollback к v37 `9a2b54b9-aeab-4abf-b2a2-01b55706eb09` / deployment `8c6204f6-a597-4f84-a7a8-2c3796547a53`.

**ПК друга ALEX/Саша:** update_status `updated/0.18.38` в 21:01:19Z; admin_status `installed_version=0.18.38`; MCP ready; все KTKQwenMCP/Tunnel/Updater Running/Automatic. Новый user/model job, модель, CUDA-инференс и Windows reboot не запускали. Историческая попытка Strata в 19:12:39Z: `failed/repairable/strata_command_failed`; модель/полные веса НЕ подтверждены. `pending_reboot` Windows Update не связан с доказанной ошибкой.

**Результат исправления:** у .34-.36 `$public`/`$release` ошибочно находились внутри `if ($doLocalAI)`, поэтому при KTK-only обновлении оба receipt отсутствовали. В .38 папка/staging отделены от модели. Теперь реальные отчёты появились: `updater_receipt_probe.registration=readable_valid`, `completion=readable_valid`; регистрация `status=scheduled` в 21:01:06Z; **запущенная** однократная SYSTEM-задача записала финальное `status=failed`, `code=updater_oneshot_task_untrusted` в 21:01:20Z. Это отказ собственного safety-check, НЕ успешное обновление службы. Ограниченный read-only Get-ScheduledTask в MCP всё ещё `state=unavailable` (9s timeout); нельзя утверждать, что задача сейчас существует или удалена.

**Следующая задача:** не запускать повторно SYSTEM-задачу и не снижать проверку безопасности вслепую. В `scripts/Upgrade-KTKUpdaterOnce.ps1` ошибка `updater_oneshot_task_untrusted` возникает только при несоответствии одного из четырёх условий: количество Actions, фиксированный исполняемый PowerShell, точное поле Arguments или Principal.UserId (ожидается SYSTEM/SID). Нужно безопасно установить **какое именно** условие отличается на ПК, например фиксированной ограниченной телеметрией без строк команд, путей, имён пользователей, секретов и без новых глобальных механизмов. Лишь затем точечная правка/Windows CI и отдельно проверенная ротация KTKUpdater. Не обходить integrity-gate; не перезапускать модель, не качать ~77GB, не менять ACL/секреты/Windows. Последний `local_ai_install_status=not_started` — устаревшая схема и не доказывает отсутствие сохранённых весов.

---

# HANDOFF — KTK Qwen Windows Local AI — 21.11.2026

## Сейчас: 20:46 UTC — диагностическая 0.18.37 установлена, модель НЕ подтверждена

**Источник:** GitHub `vl-ktk/qwen3.8-flash-next-125b-gsq-rco-abliterated-iq3-xxs`, ветка `main`. Код .37: squash PR #99, commit `5349e416039d7cba67b4736999c0214b04b85536`; предыдущий main для Git-отката: `e04000bec0dbe8aabd8ea27304128432063f4bef` (.36 с документацией). История до .37 доступна в истории этого файла.

**Выпущено:** GitHub prerelease `ktk-update-v0.18.37`: ZIP SHA-256 `0ae8025a651b6a8c90f6cda8943bd2ab42c898bec2cf2a00521449e97ffb163e`; тестовый **неподписанный** Setup.exe SHA-256 `4cb618c37a94fb31be7636fcb1cc7744d5fe47f2e54d836f37d8fda49a68f687`. Windows PR CI 6/6, Edge OAuth PASS, release CI 3/3, локально 261/261; проверки синтаксиса PASS.

**Cloudflare Worker `qwen125b-mcp`:** текущая версия `9a2b54b9-aeab-4abf-b2a2-01b55706eb09`, deployment `8c6204f6-a597-4f84-a7a8-2c3796547a53`, 100%; 7 прежних bindings; каталог 17 версий, .37 URL+SHA совпадают с GitHub. Откат Worker к .36: версия `b2f67224-23f8-4ce7-935e-64bffd4df686`, deployment `ea583dec-b0e5-4560-9483-355927825aa2`. Версию/привязки перепроверять непосредственно перед новой выкладкой.

**ПК друга ALEX/Саша (не компьютер владельца):** 20:45:46Z штатный `update_status=updated` для .37; 20:46:03Z `admin_status.updates.installed_version=0.18.37`, MCP `ready`; `KTKQwenMCP`, `KTKQwenTunnel`, `KTKQwenUpdater` = Running/Automatic. Никаких Windows reboot, новых заданий установки, повторной загрузки весов или перезапуска модели в .37 **не делали**. `user_runner_sync.code=diagnostic_only` в 20:45:44Z; предыдущий user task Ready, last result=1, last run 19:12:31Z.

**НОВЫЙ достоверный результат диагностики (.37):**
- `updater_receipt_probe.registration=missing`, `completion=missing`: фиксированные файлы `C:\ProgramData\KTK\Updater\public\updater-upgrade-registration.json` и `updater-upgrade.json` не найдены.
- `updater_upgrade_registration=null`, `updater_upgrade=null`: нет доказательства запуска/завершения одноразовой SYSTEM-задачи обновления updater.
- `updater_oneshot_task.state=unavailable`, `last_result=null`: ограниченный 9-секундный read-only запрос Windows Task Scheduler для `KTKQwenUpdaterUpgradeOnce036` не дал пригодного результата (это **не** доказательство отсутствия самой задачи).
- `system_task_diagnostic.local_ai` — только старый статический снимок 19:12:39.848Z: `status=failed`, `phase=repairable`, `code=strata_command_failed`. Live `local_ai_install_status` по-прежнему показывает старое `Ready/not_started`, `job_status=not_running`, не отражает надёжно ту попытку. Наличие полных весов модели/завершённой установки **не подтверждено**.
- `pending_reboot=true` из Windows Update/CBS; не считается причиной ошибки Strata, перезагрузку не делали.

**Почему .37:** только чтение отсутствующих receipts и отдельно ограниченный Task Scheduler RPC. Прямой `Get-ScheduledTask` внутри основной диагностики в первом PR CI подвешивал Windows-проверку; в PR #99 исправлено отдельным запросом с 9-секундным тайм-аутом. Эти ошибки CI исправлены до выпуска. .37 не планирует временную SYSTEM-задачу, не синхронизирует user runner и не устанавливает модель.

## Следующая задача

1. Не проводить новую 77-ГБ загрузку вслепую. Пока проблема в наблюдаемости активации KTK SYSTEM updater: оба receipts отсутствуют, планировщик не отвечает за отведённый интервал.
2. Найти ограниченный, фиксированный и безопасный способ отличить: «задача вообще не зарегистрирована» от «планировщик недоступен/зависает» и «служба updater не исполнила однократное обновление». Диагностировать read-only, не выполнять произвольный удалённый PowerShell, не менять ACL/секреты/рабочие данные.
3. Только после доказательства реального исполнения updater — прочитать правдивый user-scope статус Strata, точечно исправлять `strata_command_failed` с сохранением частично скачанных весов и по отдельному осмысленному плану продолжить установку. Старый `local_ai_install_status=not_started` не принимать за отсутствие всех скачанных данных.
4. Перед следующей публикацией сверить активные версии GitHub main, Cloudflare Worker, ПК и обновить этот HANDOFF с результатами и id отката.

**Безопасность:** ПК друга может использоваться для игр. Не трогать пользователя/игры, Windows reboot, secrets, ACL и не запускать модель без доказанной готовности. Установка модели не закончена.
