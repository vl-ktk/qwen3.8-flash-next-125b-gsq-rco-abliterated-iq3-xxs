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
