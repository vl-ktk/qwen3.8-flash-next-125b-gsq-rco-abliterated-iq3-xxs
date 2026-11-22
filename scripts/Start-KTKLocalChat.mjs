import { strataInstallRoot } from "./runtime/strata-installer.mjs";
import { createSc117ManualLifecycle, createSc117StrataEngine } from "./runtime/sc117-lifecycle.mjs";
import { startLocalChat } from "./runtime/local-chat.mjs";

async function main() {
  if (process.platform !== "win32" || process.arch !== "x64" ||
      !process.env.SESSIONNAME || process.env.SESSIONNAME.toLowerCase() === "services" ||
      process.argv.length !== 2) {
    process.stderr.write("Запустите панель в исходной интерактивной учётной записи Windows.\n");
    process.exitCode = 1;
    return;
  }
  strataInstallRoot(process.env.LOCALAPPDATA);
  const lifecycle = createSc117ManualLifecycle({ engine: createSc117StrataEngine() });
  const panel = await startLocalChat({ lifecycle });
  process.stdout.write(`Откройте ссылку в этом сеансе Windows и держите окно открытым.\n${panel.url}\n`);
  process.on("SIGINT", async () => {
    try {
      if (!await panel.close()) {
        process.stdout.write("Сначала выгрузите модель кнопкой в панели.\n");
      }
    } catch {
      process.stderr.write("Не удалось закрыть локальную панель.\n");
    }
  });
}

main().catch(error => {
  const message = error?.code === "EADDRINUSE"
    ? "Локальная панель уже открыта или её порт занят."
    : "Не удалось открыть локальную панель.";
  process.stderr.write(message + "\n");
  process.exitCode = 1;
});
