// ──────────────────────────────────────────────
// Branch row summary: what it is, when it was last active, its size, and its newest or matching line
// ──────────────────────────────────────────────
import { useMemo } from "react";
import { useTranslation as useUiTranslation } from "react-i18next";
import type { GlobalChatSearchResult } from "@marinara-engine/shared";
import { useCharacterSummaries } from "../../hooks/use-characters";
import { useChatMessageCount, useChatMessagePeek } from "../../hooks/use-chats";
import { branchHitParts, pickBranchSnippet, previewSpeakerName } from "../../lib/chat-branch-preview";
import { getChatDisplayName, isGeneratedBranchName, type ChatDisplaySource } from "../../lib/chat-display";
import { getChatActivityTime } from "../../lib/chat-recency";

/** Matches the sidebar hover peek, so both read one cached window per chat. */
const BRANCH_TAIL_MESSAGE_COUNT = 4;

export function formatBranchDate(value: string | number): string {
  const date = new Date(value);
  return date.toLocaleString(undefined, {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface ChatBranchTailProps {
  branch: ChatDisplaySource & Parameters<typeof getChatActivityTime>[0] & { id: string };
  /** The branch's newest message matching a search, shown in place of its last line. */
  hit?: GlobalChatSearchResult;
}

export function ChatBranchTail({ branch, hit }: ChatBranchTailProps) {
  const { t: localizeUi } = useUiTranslation();
  const { data: tail, isLoading } = useChatMessagePeek(branch.id, BRANCH_TAIL_MESSAGE_COUNT, !hit);
  const { data: count } = useChatMessageCount(branch.id);
  const snippet = useMemo(() => pickBranchSnippet(tail ?? []), [tail]);
  const { data: summaries } = useCharacterSummaries(!hit && snippet?.characterId ? [snippet.characterId] : []);

  const name = getChatDisplayName(branch);
  const date = formatBranchDate(getChatActivityTime(branch));
  // A generated name says nothing about the branch, so its last activity is the title instead.
  const [title, subtitle] = isGeneratedBranchName(name) ? [date, name] : [name, date];
  const speaker = hit
    ? (hit.speaker ?? (hit.role === "user" ? localizeUi("chat.branches.speakerYou") : null))
    : snippet
      ? (previewSpeakerName(snippet, new Map((summaries ?? []).map((row) => [row.id, row.name]))) ??
        (snippet.role === "user" ? localizeUi("chat.branches.speakerYou") : null))
      : null;

  return (
    <div className="min-w-0 flex-1">
      <div className="truncate text-[0.8125rem] font-medium text-[var(--foreground)]">{title}</div>
      <div className="truncate text-[0.625rem] text-[var(--muted-foreground)]">
        {typeof count?.count === "number" && <>{localizeUi("chat.branches.messageCount", { count: count.count })} · </>}
        {subtitle}
      </div>
      <p className="line-clamp-2 break-words text-[0.6875rem] leading-snug text-[var(--foreground)]/75">
        {speaker && <span className="font-medium text-[var(--foreground)]">{speaker}: </span>}
        {hit ? (
          branchHitParts(hit).map((part, index) =>
            part.highlighted ? (
              <mark key={index} className="rounded-sm bg-[var(--primary)]/25 text-[var(--foreground)]">
                {part.text}
              </mark>
            ) : (
              part.text
            ),
          )
        ) : snippet ? (
          snippet.content
        ) : (
          <span className="text-[var(--muted-foreground)]">
            {localizeUi(isLoading ? "ui.layout.chatsidebar.loading" : "chat.branches.noMessages")}
          </span>
        )}
      </p>
    </div>
  );
}
