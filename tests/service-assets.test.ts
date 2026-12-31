import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("VPS service assets are versioned in service/ and installed by one idempotent script", () => {
  const daily = read("service/meditation/prompts/daily.md");
  const weekly = read("service/meditation/prompts/weekly.md");
  const runner = read("service/meditation/meditation-run");
  const dailyTimer = read("service/systemd/meditation-daily.timer");
  const weeklyTimer = read("service/systemd/meditation-weekly.timer");
  const dailyUnit = read("service/systemd/meditation-daily.service");
  const installer = read("scripts/install-vps-services.sh");

  assert.ok(daily.includes("AAAA-MM-DD"), "el prompt diario lleva el marcador de fecha");
  assert.ok(daily.includes("No borres nada"), "la diaria nunca borra memoria");
  assert.ok(daily.includes("NO edites AGENTS.md"), "la diaria no edita AGENTS.md por su cuenta");
  assert.ok(weekly.includes("NO edites AGENTS.md ni skills"), "la semanal deja propuestas, no edita");
  assert.ok(weekly.includes("mem_save"), "la semanal resume en Engram");

  assert.ok(runner.includes("pi --print --no-session"), "el runner dispara sesiones Pi únicas");
  assert.ok(dailyTimer.includes("OnCalendar=*-*-* 03:30:00"), "timer diario 03:30");
  assert.ok(dailyTimer.includes("Persistent=true"), "timer diario persistente tras apagado/reboot");
  assert.ok(weeklyTimer.includes("OnCalendar=Sun *-*-* 04:30:00"), "timer semanal domingos 04:30");
  assert.ok(dailyUnit.includes("ExecStart=%h/.local/bin/meditation-run daily"), "unit diaria portable vía %h");

  assert.ok(installer.includes("enable-linger"), "el instalador activa linger de usuario");
  assert.ok(installer.includes("daemon-reload"), "el instalador recarga systemd --user");
  assert.ok(installer.includes("sync-ressy-persona"), "el instalador genera y verifica la persona");
  assert.ok(installer.includes("seo-routine.timer"), "el instalador habilita la rutina SEO interdiaria");
  const seoPrompt = read("service/seo-routine/prompt.md");
  assert.ok(seoPrompt.includes("nunca") && seoPrompt.includes("trabajo en vuelo") && seoPrompt.includes("seo-routine"), "prompt SEO acotado a la rama seo-routine");
  assert.ok(existsSync(join(root, "service/seo-routine/seo-routine-run")), "runner SEO versionado");
  assert.ok(existsSync(join(root, "service/systemd/seo-routine.timer")), "timer SEO versionado");
  const seoTimer = read("service/systemd/seo-routine.timer");
  const seoRunner = read("service/seo-routine/seo-routine-run");
  assert.ok(seoTimer.includes("OnCalendar=*-*-* 09:00:00"), "timer diario 09:00 (el runner alterna días)");
  assert.ok(seoTimer.includes("Persistent=true"), "timer SEO persistente tras apagado/reboot");
  assert.ok(seoRunner.includes("EPOCH_DAY"), "gate de paridad epoch: interdiaria real sin repetir en borde de mes");
  assert.ok(installer.includes("install-vps-services"), "el propio instalador se documenta en su header");
});

test("Ressy persona assets carry the hybrid overlay and a portable sync script", () => {
  const overlay = read("service/ressy/ressy.overlay.md");
  assert.ok(overlay.includes("<!-- BEGIN:RESSY_HYBRID -->"), "overlay delimitado");
  assert.ok(overlay.includes("<!-- END:RESSY_HYBRID -->"), "overlay delimitado (fin)");
  assert.ok(overlay.includes("Convicción antes de recomendar"), "gate de convicción incluido en la persona");

  const sync = read("service/ressy/sync-ressy-persona");
  assert.ok(sync.startsWith("#!/usr/bin/env node"), "shebang portable (sin ruta de máquina)");
  assert.ok(sync.includes("GENTLEMAN_PERSONA_PROMPT"), "extrae verbatim la base Gentleman upstream");
  assert.ok(sync.includes("NEUTRAL_PERSONA_PROMPT"), "extrae verbatim la base Neutral upstream");
  assert.ok(sync.includes("--check"), "verificación sin tocar nada");
  assert.doesNotMatch(sync, /symlinkSync/, "APPEND_SYSTEM.md se escribe como copia regular (gentle-ai sync rechaza symlinks)");
  assert.match(sync, /regular copy/, "el sync escribe APPEND_SYSTEM.md como archivo regular");

  for (const rel of [
    "service/meditation/prompts/daily.md",
    "service/meditation/prompts/weekly.md",
    "service/meditation/meditation-run",
    "service/systemd/meditation-daily.service",
    "service/systemd/meditation-daily.timer",
    "service/systemd/meditation-weekly.service",
    "service/systemd/meditation-weekly.timer",
    "service/ressy/ressy.overlay.md",
    "service/ressy/sync-ressy-persona",
    "scripts/install-vps-services.sh"
  ]) {
    assert.ok(existsSync(join(root, rel)), `existe ${rel}`);
  }
});
