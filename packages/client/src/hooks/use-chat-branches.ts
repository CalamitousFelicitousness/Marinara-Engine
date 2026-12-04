// ──────────────────────────────────────────────
// Searching the branches of a chat, and promoting one to a chat of its own
// ──────────────────────────────────────────────
import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  compileChatSearchQuery,
  matchesChatSearchQuery,
  type Chat,
  type GlobalChatSearchResponse,
} from "@marinara-engine/shared";
import { api } from "../lib/api-client";
import { showPromptDialog } from "../lib/app-dialogs";
import { branchDescendantIds } from "../lib/chat-branch-preview";
import { getChatDisplayName, isGeneratedBranchName, type ChatDisplaySource } from "../lib/chat-display";
import { openChatAtMessage } from "../lib/chat-insights";
import { chatInsightKeys } from "./use-chat-insights";
import { chatKeys } from "./use-chats";
import { useDebouncedValue } from "./use-debounced-value";
import { homeFeedKeys } from "./use-home-feed";

/** The server's cap. Matching branches past it stay in the list without an excerpt. */
const MAX_EXCERPTS = 100;

/** Narrows `branches` to those whose messages or name match the query, with each one's newest matching message. */
export function useBranchSearch<T extends ChatDisplaySource & { id: string }>(
  groupId: string | null,
  branches: readonly T[],
) {
  const [query, setQuery] = useState("");
  const typed = query.trim();
  const text = useDebouncedValue(typed, 300);
  const search = useQuery({
    queryKey: [...chatInsightKeys.all, "branches", groupId, text],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ q: text, groupId: groupId!, perChat: "1", limit: String(MAX_EXCERPTS) });
      return api.get<GlobalChatSearchResponse>(`/chat-insights/search?${params.toString()}`, { signal });
    },
    enabled: !!groupId && text.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const found = typed ? search.data : undefined;

  const hits = useMemo(() => new Map((found?.results ?? []).map((hit) => [hit.chatId, hit])), [found]);
  const results = useMemo(() => {
    if (!found) return branches;
    const matched = new Set(found.chats.map((chat) => chat.chatId));
    const names = compileChatSearchQuery(found.query);
    return branches.filter(
      (branch) => matched.has(branch.id) || matchesChatSearchQuery(getChatDisplayName(branch), names),
    );
  }, [branches, found]);

  return {
    query,
    setQuery,
    results,
    hits,
    searched: !!found,
    busy: !!typed && (typed !== text || search.isFetching),
    failed: !!typed && search.isError,
    partial: found?.partial === true,
  };
}

/** Asks for the new chat's name, then moves the branch and the branches made from it out of the group. */
export function usePromoteBranch(groupId: string | null, branches: readonly (ChatDisplaySource & { id: string })[]) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const promote = useMutation({
    mutationFn: (input: { chatId: string; branchIds: string[]; name: string }) =>
      api.post<Chat>(`/chats/group/${groupId}/promote`, input),
    onSuccess: (_chat, { chatId, branchIds, name }) => {
      for (const id of [chatId, ...branchIds]) void qc.invalidateQueries({ queryKey: chatKeys.detail(id) });
      void qc.invalidateQueries({ queryKey: chatKeys.list() });
      void qc.invalidateQueries({ queryKey: [...chatKeys.all, "group"] });
      void qc.invalidateQueries({ queryKey: homeFeedKeys.all });
      // An old branch lands far down the recency-sorted chat list.
      toast.success(t("chat.branches.promoted", { name }), {
        action: { label: t("chat.branches.openPromoted"), onClick: () => openChatAtMessage(chatId) },
      });
    },
    onError: (error) => toast.error(error.message || t("chat.branches.promoteFailed")),
  });

  const promoteBranch = async (branch: ChatDisplaySource & { id: string }) => {
    const label = getChatDisplayName(branch);
    const branchIds = branchDescendantIds(branches, branch.id);
    const name = await showPromptDialog({
      title: t("chat.branches.promote"),
      message:
        branchIds.length > 0
          ? t("chat.branches.promoteMessageWithBranches", { count: branchIds.length })
          : t("chat.branches.promoteMessage"),
      defaultValue: isGeneratedBranchName(label) ? branch.name : label,
      confirmLabel: t("chat.branches.promoteConfirm"),
    });
    if (name?.trim()) promote.mutate({ chatId: branch.id, branchIds, name: name.trim() });
  };
  return { promoteBranch, isPending: promote.isPending };
}
