// The narrator's own audio connection (#9970): narration speaks there with its own voice, dialogue stays on the
// speaking connection, and a narrator connection that is gone or cannot read hands narration back to it.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import {
  TTS_SETTINGS_KEY,
  ttsConfigSchema,
  type TTSEffectiveConfigResponse,
} from "../../../packages/shared/src/types/tts.js";
import { ttsRoutes } from "../../../packages/server/src/routes/tts.routes.js";

const requireServer = createRequire(new URL("../../../packages/server/package.json", import.meta.url));
const Fastify = requireServer("fastify") as typeof import("fastify").default;

process.env.TTS_LOCAL_URLS_ENABLED = "true";
const received: Array<{ path: string; voice: string }> = [];
const provider = createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  received.push({ path: request.url ?? "", voice: (JSON.parse(raw) as { voice?: string }).voice ?? "" });
  response.writeHead(200, { "content-type": "audio/mpeg" });
  response.end(Buffer.from([0xff, 0xfb, 0x90, 0x00]));
});
let app: ReturnType<typeof Fastify> | undefined;
try {
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;

  const isolatedData = mkdtempSync(join(tmpdir(), "marinara-tts-narrator-source-"));
  process.env.DATA_DIR = isolatedData;
  process.env.FILE_STORAGE_DIR = join(isolatedData, "storage");
  const { createFileNativeDB } = await import("../../../packages/server/src/db/file-backed-store.js");
  const { createAppSettingsStorage } =
    await import("../../../packages/server/src/services/storage/app-settings.storage.js");
  const { createConnectionsStorage } =
    await import("../../../packages/server/src/services/storage/connections.storage.js");
  const { resolveAudioConfig, resolveNarratorSource } =
    await import("../../../packages/server/src/services/tts/audio-config-resolution.js");
  const db = await createFileNativeDB();
  const storage = createAppSettingsStorage(db);
  const connections = createConnectionsStorage(db);
  await storage.set(TTS_SETTINGS_KEY, JSON.stringify(ttsConfigSchema.parse({ enabled: true })));

  const audioRow = (name: string, input: Record<string, unknown>) =>
    connections.create({ name, provider: "audio", apiKey: "", model: "tts-1", ...input } as never);
  const narratorRow = await audioRow("Narrator", {
    audioSource: "openai",
    baseUrl: `${origin}/narrator/v1`,
    audioVoice: "narrator-row-voice",
  });
  const elevenRow = await audioRow("ElevenLabs", { apiKey: "eleven-key", audioSource: "elevenlabs", audioVoice: "" });
  const mainRow = await audioRow("Main", {
    audioSource: "openai",
    baseUrl: `${origin}/main/v1`,
    audioVoice: "main-voice",
    defaultForAgents: true,
  });
  const cast = (audioSettings: Record<string, unknown>) => connections.update(mainRow.id, { audioSettings } as never);

  // ── Resolution ──
  const narratorFor = async (narrator: Record<string, unknown>) =>
    resolveNarratorSource(storage, connections, ttsConfigSchema.parse({ narratorVoiceEnabled: true, ...narrator }));
  assert.equal((await narratorFor({ narratorSource: narratorRow.id }))?.resolvedConnectionId, narratorRow.id);
  assert.equal(await narratorFor({ narratorSource: "" }), null, "no narrator connection, nothing to resolve");
  assert.equal(
    await narratorFor({ narratorSource: narratorRow.id, narratorVoiceEnabled: false }),
    null,
    "the narrator voice switched off reads narration with the speaking connection",
  );
  assert.equal(
    await narratorFor({ narratorSource: "deleted-connection" }),
    null,
    "a deleted narrator connection never resolves to the default connection",
  );
  assert.equal(await narratorFor({ narratorSource: elevenRow.id }), null, "ElevenLabs with no voice cannot narrate");
  assert.equal(
    (await narratorFor({ narratorSource: elevenRow.id, narratorSourceVoice: "rachel" }))?.resolvedConnectionId,
    elevenRow.id,
    "a narrator voice lets ElevenLabs narrate",
  );

  // ── Routes ──
  app = Fastify();
  app.decorate("db", db);
  await app.register(ttsRoutes, { prefix: "/api/tts" });
  const speak = async (payload: Record<string, unknown>) => {
    received.length = 0;
    const response = await app!.inject({
      method: "POST",
      url: "/api/tts/speak",
      payload: { text: "A line.", ...payload },
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(received.length, 1);
    return received[0]!;
  };
  const narratorIdentity = async () => {
    const response = await app!.inject({ method: "GET", url: "/api/tts/effective-config" });
    return response.json<TTSEffectiveConfigResponse>().config.narratorSourceIdentity;
  };

  await cast({ narratorVoiceEnabled: true, narratorSource: narratorRow.id, narratorSourceVoice: "narrator-own" });
  assert.equal((await resolveAudioConfig(storage, connections)).resolvedConnectionId, mainRow.id);
  assert.deepEqual(
    await narratorIdentity(),
    { source: "openai", baseUrl: `${origin}/narrator/v1`, model: "tts-1", voice: "narrator-row-voice" },
    "readers key narration clips by the narrator connection",
  );
  assert.deepEqual(
    await speak({ narrator: true, voice: "line-voice" }),
    { path: "/narrator/v1/audio/speech", voice: "narrator-own" },
    "narration speaks on the narrator connection with the narrator's voice",
  );
  assert.deepEqual(
    await speak({ voice: "line-voice" }),
    { path: "/main/v1/audio/speech", voice: "line-voice" },
    "dialogue stays on the speaking connection",
  );

  await cast({ narratorVoiceEnabled: true, narratorSource: narratorRow.id, narratorSourceVoice: "" });
  assert.deepEqual(
    await speak({ narrator: true, voice: "line-voice" }),
    { path: "/narrator/v1/audio/speech", voice: "narrator-row-voice" },
    "an empty narrator voice uses the narrator connection's own voice",
  );

  for (const narrator of [
    { narratorSource: "deleted-connection" },
    { narratorSource: elevenRow.id },
    { narratorSource: narratorRow.id, narratorVoiceEnabled: false },
  ]) {
    await cast({ narratorVoiceEnabled: true, narratorSourceVoice: "", ...narrator });
    assert.equal(await narratorIdentity(), null, JSON.stringify(narrator));
    assert.deepEqual(
      await speak({ narrator: true, voice: "line-voice" }),
      { path: "/main/v1/audio/speech", voice: "line-voice" },
      `narration falls back to the speaking connection: ${JSON.stringify(narrator)}`,
    );
  }
} finally {
  try {
    await app?.close();
  } finally {
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
}

console.info("TTS narrator source regression passed");
