# HANDOFF — KTK Qwen Windows Local AI — 2026-11-21 21:40 UTC

## Текущий проверенный результат

**Источник:** GitHub `main`, PR #102, code commit `b075b269847f090f25a803b5983a537d74380877`, релиз `ktk-update-v0.18.40`. Git code rollback: `e7eab68130ad2162cd9de233324954d7853b8c87` (версия .39). GitHub prerelease ZIP SHA-256 `c3f983b12ab2bb756324e0f55a1fce517b4f99855520daf827bb8b24bbe77a4e`, unsigned Windows Setup.exe SHA-256 `a40da9e0268b003dda9962300f10e209c262551cdb57bb59c3db460c8d0b8342`. Тесты: 262/262, npm check, diff check, Windows CI 6/6, Edge PASS, release CI 3/3.

**Cloudflare:** Worker `qwen125b-mcp` v40 `0c3a359a-823a-4cdd-b585-fe0c081e6aaf`, deployment `e7440c53-8125-424f-acba-23fa52f9718f`, 100%, 7 bindings, approved catalog 20 versions. Worker rollback .39: `2c0b9fcd-0676-4337-b8d1-db7b0afd1890`, deployment `12c42d06-f10b-472c-a4cc-b4bb23ad6bbb`. Перед новой выкладкой перепроверить Worker/version/bindings.

**ПК друга ALEX/Саша (НЕ ПК владельца):** 2026-11-21 21:34:31Z update status `updated/0.18.40`; 21:35:39Z admin `installed_version=0.18.40`, MCP ready v0.15.2. `KTKQwenMCP`, `KTKQwenTunnel`, `KTKQwenUpdater` все Running/Automatic. Самообновление KTK updater через проверенную SYSTEM one-shot задачу **успешно**: `updater_upgrade.status=upgraded` в 21:34:34Z, `code=null`, receipts registration/completion оба `readable_valid`. Никакого Windows reboot, старта модели, новой загрузки весов не было.

**Что исправлено .39–.40:** в .39 точная диагностика показала `action_single=true`, `executable_exact=true`, `arguments_exact=true`, `principal_literal=false`, но `principal_resolves_system=true`. .40 проверяет канонический SID `S-1-5-18`, а не строковое написание NT AUTHORITY\\SYSTEM. Остальные integrity-checks не ослаблены; Windows native tests с правильным/неправильным principal прошли. После .40 ротация updater реально состоялась.

## Незаконченная задача: Strata + SC117 IQ3_XXS

Исторический установленный user task `KTKQwenUserUpdater` возвращал exit 1 в 19:12:31Z; записанный SYSTEM-снимок в 19:12:39Z: `local_ai.status=failed`, `phase=repairable`, `code=strata_command_failed`. Текущий `local_ai_install_status` показывает `task_state=Ready`, `job_status=not_running`, `installation_status=not_started`, `phase=unknown`. Это **не** подтверждение, что модель отсутствует, что все 77 ГБ потеряны или что Strata исправна: USER-данные не видны из SYSTEM. `runtime_check`: machine-wide Strata не обнаружена, `per_user_install_checked=false`, CUDA execution not tested; nvidia-smi от service вернул nonzero (не доказательство неисправности GPU). `pending_reboot=true` от Windows Update/CBS, **не** установленная причина ошибки Strata.

Read-only readiness: `C:\\` NVMe около 295 ГБ свободно, `D:\\` NVMe около 1.83 ТБ свободно. Read-only `local_ai_install_prepare(operation=repair)`: операция `ready_for_owner_confirmation`, fixed user-account task, pinned Strata v0.2.17 + SC117 IQ3_XXS, ожидаемый объём ~76,966,598,276 байт, `rollback=Keep already verified shards; retry resumably`, **не запускает CUDA inference / model load**. План требует однократной фразы OWNER в чате, действует 300 секунд; предыдущий preview `cac7dba6c491f70a3555d2291fdfb9e5` НЕ считать постоянным (в случае истечения выпустить новый). **На момент записи repair НЕ отправляли**, скачивание НЕ начинали. Не передавать confirmation за владельца.

## Следующие действия

1. Получить **новое подтверждение от владельца** на текущий read-only repair preview (в точном формате, указанном MCP). Только после этого вызывать `local_ai_repair` с соответствующим `plan_id` и confirmation; не использовать произвольные команды и не удалять сохранённые shards.
2. Проверить `local_ai_install_status` / `pc_install_diagnostics` после запуска, отличать старый статический SYSTEM snapshot от фактического user-scope отчёта. Если снова `strata_command_failed`, выявить точную причину без чтения секретов/глобальных изменений.
3. После проверенной подготовки веса+Strata отдельно разрабатывать/проверять stage 4: localhost-only панель и локальный lifecycle/inference. Нынешний `model_load_control=not_installed_stage_4`; обещать готовую модель нельзя.
4. Не трогать активные игры, Windows reboot, ACL, секреты, system updates. Не запускать модель автоматически. Перед новым выпуском прочитать свежий HANDOFF и проверять main/Worker/PC версии; после выкладки обновлять этот файл и IDs отката.

## Откат

Git source .39 `e7eab68130ad2162cd9de233324954d7853b8c87`; Cloudflare предыдущая Worker version/deployment указана выше. Для PC откат только штатным проверенным KTK release после отдельного осмысленного решения, без удаления весов. Документационный коммит этого HANDOFF не меняет бинарники.
