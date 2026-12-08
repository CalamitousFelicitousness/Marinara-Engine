// Multiswipe candidates share one prompt, so a {{setvar}} that prompt ran and the lorebook
// timing its scan advanced belong to every candidate. Browsing from candidate 1 to another
// must not undo either.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "marinara-multi-swipe-chat-variables-"));
process.env.DATA_DIR = dir;
process.env.FILE_STORAGE_DIR = join(dir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";
const requireServer = createRequire(new URL("../../../packages/server/package.json", import.meta.url));
const Fastify = requireServer("fastify") as typeof import("fastify").default;
const { getDB, closeDB } = await import("../../../packages/server/src/db/connection.js");
const { generateRoutes } = await import("../../../packages/server/src/routes/generate.routes.js");
const { createChatsStorage } = await import("../../../packages/server/src/services/storage/chats.storage.js");
const { createConnectionsStorage } = await import("../../../packages/server/src/services/storage/connections.storage.js");
const { createLorebooksStorage } = await import("../../../packages/server/src/services/storage/lorebooks.storage.js");
const { createCharactersStorage } = await import("../../../packages/server/src/services/storage/characters.storage.js");
const { characterDataSchema } = await import("../../../packages/shared/src/index.js");

let completions = 0;
const provider = createServer(async (request, response) => {
  for await (const _chunk of request) void _chunk;
  completions += 1;
  const content = `Candidate ${completions}.`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
  );
});
const db = await getDB();
const chats = createChatsStorage(db);
const app = Fastify();
app.decorate("db", db);
app.decorate("activeGenerations", new Map());
await app.register(generateRoutes, { prefix: "/api/generate" });
try {
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
  const address = provider.address();
  assert.ok(address && typeof address === "object");
  const connection = await createConnectionsStorage(db).create({
    name: "Local fixture",
    provider: "custom",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    model: "fixture",
    apiKey: "fixture",
    maxContext: 32768,
  });
  assert.ok(connection);
  const character = await createCharactersStorage(db).create(characterDataSchema.parse({ name: "Mira" }));
  assert.ok(character);
  const lorebooks = createLorebooksStorage(db);
  const book = await lorebooks.create({ name: "Marker" });
  assert.ok(book);
  await lorebooks.createEntry({
    lorebookId: book.id,
    name: "Marker",
    content: "Met: {{setvar::met::yes}}{{getvar::met}}",
    constant: true,
  } as never);
  const timed = await lorebooks.createEntry({
    lorebookId: book.id,
    name: "Timed",
    content: "Timed lore.",
    keys: ["hello"],
    cooldown: 3,
  } as never);
  assert.ok(timed);
  const timedId = timed.id;
  const chat = (await chats.create({
    name: "Multiswipe variables",
    mode: "roleplay",
    characterIds: [character.id],
    connectionId: connection.id,
    promptPresetId: null,
  }))!;
  await chats.patchMetadata(chat.id, { enableAgents: false, enableTools: false, activeLorebookIds: [book.id] });
  const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
  const met = async () => parse((await chats.getById(chat.id))!.metadata).macroVariables?.met;
  const timing = async () => parse((await chats.getById(chat.id))!.metadata).entryTimingStates?.[timedId];

  const response = await app.inject({
    method: "POST",
    url: "/api/generate/",
    payload: { chatId: chat.id, userMessage: "Hello.", candidateCount: 3 },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.ok(!response.body.includes('"type":"error"'), response.body);
  assert.equal(completions, 3, "three candidates were generated");
  assert.equal(await met(), "yes", "the turn's prompt set the variable");
  const turnTiming = await timing();
  assert.ok(turnTiming, "the turn's scan started the timed entry's cooldown");

  const reply = (await chats.listMessages(chat.id)).at(-1)!;
  assert.equal(reply.role, "assistant");
  const swipes = await chats.getSwipes(reply.id);
  assert.equal(swipes.length, 3);
  const timingRecords = swipes.map((swipe) => parse(swipe.extra)?.lorebookTimingChanges);
  assert.ok(timingRecords[0], "candidate 1 records the turn's lorebook timing");
  for (const record of timingRecords) {
    assert.deepEqual(record, timingRecords[0], "every candidate carries candidate 1's timing record");
  }
  for (const index of [1, 2, 0]) {
    await chats.setActiveSwipe(reply.id, index);
    assert.equal(await met(), "yes", `browsing to candidate ${index + 1} keeps the turn's variables`);
    assert.deepEqual(await timing(), turnTiming, `browsing to candidate ${index + 1} keeps the turn's lorebook timing`);
  }
} finally {
  await app.close();
  await new Promise<void>((done) => provider.close(() => done()));
  await closeDB();
  rmSync(dir, { recursive: true, force: true });
}

console.log("multi-swipe-chat-variables regression passed.");
