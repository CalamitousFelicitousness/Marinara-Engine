// Active author's note presets live outside chat metadata. Every pass that scans the
// turn's text before macros resolve has to read them too: lorebook includes, decision
// statements, and the agents that pick which characters reply.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "marinara-author-note-sources-"));
process.env.DATA_DIR = dir;
process.env.FILE_STORAGE_DIR = join(dir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";

const { createLorebookSchema, createLorebookEntrySchema } = await import("../../../packages/shared/src/index.js");
const { getDB, closeDB } = await import("../../../packages/server/src/db/connection.js");
const { createAgentsStorage } = await import("../../../packages/server/src/services/storage/agents.storage.js");
const { createAuthorNotePresetsStorage } =
  await import("../../../packages/server/src/services/storage/author-note-presets.storage.js");
const { createChatsStorage } = await import("../../../packages/server/src/services/storage/chats.storage.js");
const { createConnectionsStorage } =
  await import("../../../packages/server/src/services/storage/connections.storage.js");
const { createLorebooksStorage } = await import("../../../packages/server/src/services/storage/lorebooks.storage.js");
const { createPromptsStorage } = await import("../../../packages/server/src/services/storage/prompts.storage.js");
const { generateRoutes } = await import("../../../packages/server/src/routes/generate.routes.js");
const requireServer = createRequire(new URL("../../../packages/server/package.json", import.meta.url));
const Fastify = requireServer("fastify") as typeof import("fastify").default;

const db = await getDB();
const prompts: string[] = [];
const asked: string[] = [];
const provider = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  if (request.url?.endsWith("/systemone")) {
    const answers: Record<string, unknown> = {};
    for (const [id, question] of Object.entries(body.questions as Record<string, { instructions?: string }>)) {
      asked.push(question.instructions ?? "");
      answers[id] = { type: "noul", noul: 0.9 };
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ answers }));
    return;
  }
  prompts.push(JSON.stringify(body.messages ?? []));
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Reply." }, finish_reason: null }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
const app = Fastify();
app.decorate("db", db);
app.decorate("activeGenerations", new Map());
await app.register(generateRoutes, { prefix: "/api/generate" });

try {
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
  const address = provider.address();
  assert(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const connections = createConnectionsStorage(db);
  const connection = await connections.create({
    name: "Chat fixture",
    provider: "custom",
    baseUrl,
    model: "fixture",
    apiKey: "fixture",
    maxContext: 8192,
    maxTokensOverride: 256,
  });
  assert(connection);
  assert(
    await connections.create({
      name: "Decision fixture",
      provider: "decision",
      decisionSource: "custom",
      baseUrl,
      model: "jev-latest",
      maxStateTokens: 3500,
      defaultForAgents: true,
    }),
  );

  const lorebooks = createLorebooksStorage(db);
  const world = await lorebooks.create(createLorebookSchema.parse({ name: "World" }));
  await lorebooks.createEntry(
    createLorebookEntrySchema.parse({
      lorebookId: world.id,
      name: "Shared rules",
      content: "SHARED_RULES",
      enabled: false,
    }),
  );

  const notes = createAuthorNotePresetsStorage(db);
  const active = await notes.create({
    name: "Standing note",
    content: `PRESET_NOTE {{include::Shared rules}} {{#if decision:"A fight breaks out"}}NOTE_FIGHT{{/if}}`,
  });
  const inactive = await notes.create({
    name: "Unused note",
    content: `{{#if decision:"An inactive preset asks this"}}x{{/if}}`,
  });
  assert(active && inactive);

  const presets = createPromptsStorage(db);
  const preset = await presets.create({ name: "Plain", parameters: { maxTokens: 256, maxContext: 8192 } });
  assert(preset);
  await presets.createSection({
    presetId: preset.id,
    identifier: "history",
    name: "Chat History",
    isMarker: true,
    markerConfig: { type: "chat_history" },
  } as never);

  const activityAgent = "note-activity-fixture";
  await createAgentsStorage(db).create({
    type: activityAgent,
    name: activityAgent,
    phase: "pre_generation",
    connectionId: null,
    promptTemplate: `AGENT ${activityAgent}:`,
    settings: {
      resultType: "character_activity_update",
      customCapabilities: { manage_chat_characters: true },
      contextSources: { chatHistory: true, authorNotes: true },
    },
  } as never);

  const chats = createChatsStorage(db);
  const chat = await chats.create({
    name: "Preset note turn",
    mode: "roleplay",
    characterIds: [],
    connectionId: connection.id,
    promptPresetId: preset.id,
  } as never);
  assert(chat);
  await chats.patchMetadata(chat.id, {
    activeLorebookIds: [world.id],
    activeAuthorNotePresetIds: [active.id],
    enableAgents: true,
    activeAgentIds: [activityAgent],
    enableMemoryRecall: false,
  });

  const turn = await app.inject({
    method: "POST",
    url: "/api/generate/",
    payload: { chatId: chat.id, userMessage: "Swords are drawn." },
  });
  assert.equal(turn.statusCode, 200, turn.body);

  const activityRequest = prompts.find((body) => body.includes(`AGENT ${activityAgent}:`));
  assert.ok(activityRequest, "the character activity agent ran");
  assert.match(
    activityRequest,
    /PRESET_NOTE SHARED_RULES/u,
    "the character activity agent reads active preset notes, with their macros filled in",
  );
  assert.doesNotMatch(activityRequest, /\{\{/u, "and no raw macro");

  const reply = prompts.findLast((body) => !body.includes(`AGENT ${activityAgent}:`)) ?? "";
  assert.match(reply, /PRESET_NOTE SHARED_RULES/u, "a preset note's include is filled in");
  assert.ok(asked.includes("A fight breaks out"), "a preset note's decision statement is asked");
  assert.match(reply, /NOTE_FIGHT/u, "and its yes reaches the prompt");
  assert.ok(!asked.includes("An inactive preset asks this"), "a preset the chat has switched off is not read");

  // The dry run plans the same statements from the same sources.
  const dryRun = await app.inject({
    method: "POST",
    url: "/api/generate/dryRun",
    payload: { chatId: chat.id, returnPrompt: true },
  });
  assert.equal(dryRun.statusCode, 200, dryRun.body);
  assert.match(dryRun.body, /PRESET_NOTE SHARED_RULES/u, "a dry run fills in the include too");
} finally {
  await app.close();
  await new Promise<void>((done) => provider.close(() => done()));
  await closeDB();
  rmSync(dir, { recursive: true, force: true });
}

console.log("author-note-preset-sources regression passed.");
