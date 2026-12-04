// Promoting a branch moves it, and the branches made from it, out of the group under a new chat name.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "marinara-chat-branch-promote-"));
process.env.DATA_DIR = dataDir;
process.env.FILE_STORAGE_DIR = join(dataDir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";
process.env.LOG_LEVEL = "silent";

const { buildApp } = await import("../../../packages/server/src/app.js");
const { closeDB } = await import("../../../packages/server/src/db/connection.js");
const app = await buildApp();

try {
  await app.ready();
  const call = async (method: "GET" | "POST", url: string, payload?: object) => {
    const response = await app.inject({ method, url: `/api/chats${url}`, ...(payload && { payload }) });
    return { status: response.statusCode, body: response.json() };
  };
  const create = async (name: string, extra: object = {}) =>
    (await call("POST", "", { name, mode: "roleplay", characterIds: [], ...extra })).body;
  const branchOf = async (chatId: string) => (await call("POST", `/${chatId}/branch`, {})).body;
  const groupIds = async (groupId: string) =>
    (await call("GET", `/group/${groupId}`)).body.map((chat: { id: string }) => chat.id).sort();

  const root = await create("Long story");
  const branch = await branchOf(root.id);
  const child = await branchOf(branch.id);
  const sibling = await branchOf(root.id);
  const promote = (payload: object, groupId: string = branch.groupId) =>
    call("POST", `/group/${groupId}/promote`, payload);

  const moved = await promote({ chatId: branch.id, branchIds: [child.id], name: "  Side story  " });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.name, "Side story");
  assert.equal(moved.body.metadata.branchName, undefined, "the chat shows its new name, not its branch label");
  assert.equal(moved.body.metadata.branchParentChatId, root.id, "the fork it came from stays recorded");
  assert.notEqual(moved.body.groupId, branch.groupId);
  assert.deepEqual(await groupIds(moved.body.groupId), [branch.id, child.id].sort(), "its own branches come along");
  assert.deepEqual(await groupIds(branch.groupId), [root.id, sibling.id].sort(), "the rest stay together");
  const movedChild = (await call("GET", `/${child.id}`)).body;
  assert.equal(movedChild.name, "Side story", "a thread's chats share its name");
  assert.equal(movedChild.metadata.branchName, child.metadata.branchName, "a moved branch keeps its label");

  const alone = await promote({ chatId: sibling.id, name: "Alone" });
  assert.equal(alone.body.groupId, null, "a branch promoted on its own has no group");

  const refused = async (payload: object, status: number, groupId?: string) =>
    assert.equal((await promote(payload, groupId)).status, status, JSON.stringify(payload));
  await refused({ chatId: root.id, name: "Everything" }, 400);
  await refused({ chatId: child.id, name: "Elsewhere" }, 404);
  await refused({ chatId: root.id, name: "   " }, 400);

  const game = await create("Session 1", { mode: "game", groupId: "game-1" });
  await create("Session 2", { mode: "game", groupId: "game-1" });
  await refused({ chatId: game.id, name: "Split game" }, 400, "game-1");
  assert.equal((await groupIds("game-1")).length, 2, "a refused promotion moves nothing");
} finally {
  await app.close();
  await closeDB();
  rmSync(dataDir, { recursive: true, force: true });
}

console.log("chat-branch-promote regression passed.");
