import type { GlobalChatSearchResult } from "@marinara-engine/shared";
import { parseChatMetadata } from "./chat-display";
import { parseMessageExtraRecord } from "./chat-message-extra";
import { splitSnippet, type SnippetPart } from "./chat-insights-display";
import { isMessageHiddenFromUser } from "./chat-message-visibility";
import { compareChatsByActivityDesc } from "./chat-recency";

type BranchOrderFields = Parameters<typeof compareChatsByActivityDesc>[0] & { id: string };

/** Active branch first, then most recent activity. */
export function orderBranches<T extends BranchOrderFields>(rows: readonly T[], activeChatId: string | null): T[] {
  return [...rows].sort((left, right) => {
    if (left.id === activeChatId) return -1;
    if (right.id === activeChatId) return 1;
    return compareChatsByActivityDesc(left, right);
  });
}

interface BranchLineageFields {
  id: string;
  metadata?: unknown;
}

const branchParentId = (branch: BranchLineageFields) => parseChatMetadata(branch.metadata).branchParentChatId;

/** Ids of the branches made from `chatId`, at any depth. */
export function branchDescendantIds(branches: readonly BranchLineageFields[], chatId: string): string[] {
  const found = new Set([chatId]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const branch of branches) if (found.has(branchParentId(branch))) found.add(branch.id);
  }
  found.delete(chatId);
  return [...found];
}

/** The chat every other branch was made from; null when several have no parent here, as imported ones do. */
export function soleBranchRootId(branches: readonly BranchLineageFields[]): string | null {
  const ids = new Set(branches.map((branch) => branch.id));
  const roots = branches.filter((branch) => !ids.has(branchParentId(branch)));
  return roots.length === 1 ? roots[0]!.id : null;
}

interface BranchPreviewMessage {
  id: string;
  role: string;
  characterId?: string | null;
  content: string;
  extra?: unknown;
}

/** Messages a reader would see in the transcript, in their original order. */
export function visibleBranchMessages<T extends BranchPreviewMessage>(messages: readonly T[]): T[] {
  return messages.filter((message) => !isMessageHiddenFromUser(message) && message.content.trim().length > 0);
}

/** Newest visible message of `tail` (oldest first), shown as a branch's popover snippet. */
export function pickBranchSnippet<T extends BranchPreviewMessage>(tail: readonly T[]): T | null {
  const visible = visibleBranchMessages(tail);
  return visible[visible.length - 1] ?? null;
}

const MAX_HIT_LEAD = 32;

/** A search excerpt with little text before its first match, which a two-line row would otherwise cut off. */
export function branchHitParts(hit: Pick<GlobalChatSearchResult, "snippet" | "highlights">): SnippetPart[] {
  const parts = splitSnippet(hit.snippet, hit.highlights);
  const lead = parts[0];
  if (!lead || lead.highlighted || parts.length === 1 || lead.text.length <= MAX_HIT_LEAD) return parts;
  return [{ ...lead, text: `…${lead.text.slice(-MAX_HIT_LEAD).replace(/^\S*\s+/u, "")}` }, ...parts.slice(1)];
}

/** Speaker name for a preview row; null when the caller should fall back to a role label. */
export function previewSpeakerName(
  message: BranchPreviewMessage,
  characterNames: ReadonlyMap<string, string>,
): string | null {
  if (message.role === "user") {
    const persona = parseMessageExtraRecord(message.extra).personaSnapshot as { name?: unknown } | null | undefined;
    return typeof persona?.name === "string" && persona.name.trim() ? persona.name.trim() : null;
  }
  return message.characterId ? (characterNames.get(message.characterId) ?? null) : null;
}
