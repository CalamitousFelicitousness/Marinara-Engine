import { useTranslation } from "react-i18next";
import type { useBranchSearch } from "../../hooks/use-chat-branches";
import { SearchInput } from "../ui/SearchInput";

/** The search over a list of branches, with a line for a search that failed or ran out of time. */
export function ChatBranchSearchField({ search }: { search: ReturnType<typeof useBranchSearch> }) {
  const { t } = useTranslation();
  const note = search.failed ? "chatInsights.search.failed" : search.partial ? "chatInsights.search.partial" : null;
  return (
    <div className="shrink-0">
      <SearchInput
        size="compact"
        value={search.query}
        onChange={search.setQuery}
        label={t("chat.branches.searchLabel")}
        placeholder={t("chat.branches.searchPlaceholder")}
        resultCount={search.searched ? search.results.length : undefined}
        busy={search.busy}
      />
      {note && (
        <p role="status" className="px-1 pt-1 text-[0.6875rem] text-[var(--muted-foreground)]">
          {t(note)}
        </p>
      )}
    </div>
  );
}
