import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("dashboard reads regional operational state from the orchestrator instead of simulating sends", async () => {
  const page = await readFile(new URL("app/page.tsx", root), "utf8");

  assert.match(page, /Nexo Ops/);
  assert.match(page, /\/v1\/dashboard/);
  assert.match(page, /\/api\/health/);
  assert.match(page, /\/v1\/instances\/\$\{position\.instanceId\}\/control/);
  assert.match(page, /REGIÕES/);
  assert.match(page, /String\(region\.regionNumber\)/);
  assert.match(page, /Buscar cidade ou região/);
  assert.match(page, /regionNumber/);
  assert.doesNotMatch(
    page,
    /initialSessions|startSimulation|Simulação iniciada/,
  );
  assert.match(page, /\/v1\/notifications/);
  assert.match(page, /Notificações/);
});

test("dashboard exposes A\/B slots, filters and non-destructive control state", async () => {
  const [page, css] = await Promise.all([
    readFile(new URL("app/page.tsx", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
  ]);

  assert.match(page, /checkpointOrdinal/);
  assert.match(page, /slot-badge/);
  assert.match(page, /connectionQr/);
  assert.match(page, /QRCodeSVG/);
  assert.match(page, /contacts\/import-csv/);
  assert.match(page, /group-publication-groups/);
  assert.match(page, /api\/auth\/session/);
  assert.match(page, /não são reenviados automaticamente/);
  assert.match(page, /"pause" \| "resume" \| "stop"/);
  assert.match(css, /\.region-slot-grid/);
  assert.match(css, /\.slot-badge/);
  assert.match(css, /\.status-ready/);
});
