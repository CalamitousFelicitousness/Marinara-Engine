// regression-layout: source-path the branch panel's markup is checked in its source; no Node harness renders it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  branchDescendantIds,
  branchHitParts,
  orderBranches,
  pickBranchSnippet,
  previewSpeakerName,
  soleBranchRootId,
  visibleBranchMessages,
} from "../../../packages/client/src/lib/chat-branch-preview.js";
import { isGeneratedBranchName } from "../../../packages/client/src/lib/chat-display.js";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

const branches = [
  { id: "old", updatedAt: "2026-09-01T00:00:00Z", lastMessageAt: "2026-09-01T00:00:00Z" },
  { id: "active", updatedAt: "2026-09-02T00:00:00Z", lastMessageAt: "2026-09-02T00:00:00Z" },
  { id: "recent", updatedAt: "2026-09-03T00:00:00Z", lastMessageAt: "2026-09-03T00:00:00Z" },
];
assert.deepEqual(
  orderBranches(branches, "active").map((branch) => branch.id),
  ["active", "recent", "old"],
  "the active branch leads, the rest follow by activity",
);
assert.deepEqual(
  branches.map((branch) => branch.id),
  ["old", "active", "recent"],
  "ordering leaves the cached rows untouched",
);

// Promotion takes the branches made from a branch along, so it needs the lineage inside the group.
const lineage = (id: string, parent?: string) => ({ id, metadata: parent ? { branchParentChatId: parent } : {} });
const family = [lineage("grandchild", "child"), lineage("root"), lineage("child", "root"), lineage("other", "root")];
assert.deepEqual(branchDescendantIds(family, "child"), ["grandchild"]);
assert.deepEqual(branchDescendantIds(family, "root").sort(), ["child", "grandchild", "other"]);
assert.deepEqual(branchDescendantIds([lineage("a", "b"), lineage("b", "a")], "a"), ["b"], "a loop ends");
assert.equal(soleBranchRootId(family), "root", "promoting the root would move the whole group");
assert.equal(soleBranchRootId([lineage("import-1"), lineage("import-2")]), null, "imported branches have no root");

for (const name of ["New Branch", "Amy - 2026-08-13@02h31m48s", "Amy - 2024-3-1 @12h 30m 10s 123ms"]) {
  assert.equal(isGeneratedBranchName(name), true, name);
}
for (const name of ["The long way home", "Rewrite 2026-08-13"]) assert.equal(isGeneratedBranchName(name), false, name);

const excerpt = `${"word ".repeat(20)}silver moon`;
const hitParts = branchHitParts({ snippet: excerpt, highlights: [[100, 106]] });
assert.deepEqual(hitParts.slice(1), [
  { text: "silver", highlighted: true },
  { text: " moon", highlighted: false },
]);
assert.match(hitParts[0]!.text, /^…(word )+$/u, "the text before a match is cut at a word");
assert.ok(hitParts[0]!.text.length <= 33, "and is short enough for the match to show");
assert.equal(branchHitParts({ snippet: "a silver moon", highlights: [[2, 8]] })[0]!.text, "a ");

const message = (
  id: string,
  role: string,
  content: string,
  extra: unknown = {},
  characterId: string | null = null,
) => ({
  id,
  role,
  content,
  extra,
  characterId,
});
const tail = [
  message("u1", "user", "Can I get closer?", JSON.stringify({ personaSnapshot: { name: "Rin" } })),
  message("a1", "assistant", "The mandibles click.", {}, "amy"),
  message("h1", "assistant", "stored for context", { hiddenFromUser: true }, "amy"),
  message("e1", "assistant", "   ", {}, "amy"),
];
assert.deepEqual(
  visibleBranchMessages(tail).map((row) => row.id),
  ["u1", "a1"],
  "hidden and blank rows never reach the preview",
);

const snippet = pickBranchSnippet(tail);
assert.ok(snippet, "a tail with visible messages yields a snippet");
assert.ok(visibleBranchMessages(tail).includes(snippet!), "the snippet is one of the visible tail messages");
assert.equal(pickBranchSnippet([]), null);
assert.equal(pickBranchSnippet([tail[2]!, tail[3]!]), null, "an all-hidden tail has no snippet");

const names = new Map([["amy", "Amy"]]);
assert.equal(previewSpeakerName(tail[0]!, names), "Rin", "user rows use the persona snapshot, even as a JSON string");
assert.equal(previewSpeakerName(tail[1]!, names), "Amy");
assert.equal(previewSpeakerName(message("u2", "user", "hi"), names), null, "no snapshot falls back to a role label");
assert.equal(previewSpeakerName(message("a2", "assistant", "hi", {}, "gone"), names), null);

const selectorSource = readFileSync(
  join(repositoryRoot, "packages/client/src/features/chat-settings/ChatBranchesPanel.tsx"),
  "utf8",
);
const modalRendererSource = readFileSync(
  join(repositoryRoot, "packages/client/src/components/layout/ModalRenderer.tsx"),
  "utf8",
);
assert.match(selectorSource, /openModal\("chat-branch-browser"/u, "the branches drawer opens the browser");
assert.match(selectorSource, /<ChatBranchTail /u, "drawer rows show the branch tail");
const tailSource = readFileSync(join(repositoryRoot, "packages/client/src/components/chat/ChatBranchTail.tsx"), "utf8");
assert.match(modalRendererSource, /case "chat-branch-browser":/u, "the browser is registered with ModalRenderer");

// Opening a chat touches updatedAt, so a branch date read from it moves on every switch.
const browserSource = readFileSync(
  join(repositoryRoot, "packages/client/src/components/modals/ChatBranchBrowserModal.tsx"),
  "utf8",
);
for (const [name, source] of [
  ["drawer", selectorSource],
  ["row", tailSource],
  ["browser", browserSource],
] as const) {
  assert.doesNotMatch(source, /(?<!chat\.branches)\.updatedAt\b/u, `${name} branch dates must not read updatedAt`);
  if (name !== "drawer") assert.match(source, /getChatActivityTime\(/u, `${name} dates come from getChatActivityTime`);
}

console.log("chat-branch-preview regression passed.");
