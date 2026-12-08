import { ChevronRight, X } from "lucide-react";
import { characterTrackerLockKey, isTrackerFieldHidden, type PresentCharacter } from "@marinara-engine/shared";
import { cn } from "../../../../lib/utils";
import { visibleText } from "../../lib/tracker-display";
import { TRACKER_DETAIL_TEXT_CLASS } from "../../lib/tracker-row-layout";
import { useCharacterTrackerFieldOn, useTrackerLockContext } from "../TrackerLockContext";
import { useTranslation as useUiTranslation } from "react-i18next";

/**
 * One character reduced to a scannable line.
 *
 * Deliberately inert apart from expanding and deleting: the name, emoji, mood
 * and avatar are all editable on the expanded card, and duplicating those
 * controls here would put four nested buttons inside the row's own toggle.
 */
const ROW_CLASS =
  "group/collapsed relative flex min-h-7 w-full items-center gap-1.5 rounded-md border border-[color-mix(in_srgb,var(--tracker-profile-dialogue-border)_30%,transparent)] bg-[image:var(--tracker-profile-field-material)] pl-1 pr-1 shadow-[inset_0_1px_0_color-mix(in_srgb,var(--foreground)_4%,transparent)] transition-colors [background-blend-mode:var(--tracker-profile-field-material-blend)] hover:border-[color-mix(in_srgb,var(--tracker-profile-dialogue-border)_46%,transparent)]";
const TOGGLE_CLASS =
  "flex min-w-0 flex-1 items-center gap-1.5 rounded-sm py-0.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--border)]";
const CHEVRON_CLASS =
  "shrink-0 text-[color:color-mix(in_srgb,var(--tracker-profile-rule)_45%,var(--tracker-profile-text)_55%)] transition-transform group-hover/collapsed:translate-x-px";
// object-cover, no avatarCrop: the panel frames tracker avatars with the
// character's portraitFocus/portraitZoom, and the cards ignore avatarCrop
// entirely. Honouring it only here would frame a character one way collapsed
// and another way expanded.
const AVATAR_CLASS =
  "relative flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[color-mix(in_srgb,var(--tracker-profile-nameplate-rule)_34%,transparent)] bg-[var(--muted)] shadow-[0_2px_5px_rgba(0,0,0,0.22)]";
const NAME_CLASS =
  "min-w-0 flex-1 truncate font-semibold text-[color:var(--tracker-profile-text)] text-[length:var(--tracker-fs-0-6875)] leading-[1.3]";
// Mood gives up its width first: a name that cannot be read identifies nobody.
const MOOD_CLASS = cn(
  "min-w-0 shrink truncate text-right text-[color:var(--tracker-profile-muted-text)]",
  TRACKER_DETAIL_TEXT_CLASS,
);
const REMOVE_BUTTON_CLASS =
  "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-[var(--destructive)] transition-colors hover:bg-[var(--destructive)]/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--border)]";

export function CollapsedCharacterRow({
  character,
  characterIndex,
  avatarMedia,
  onToggleCollapsed,
  onRemove,
  deleteMode = false,
  className,
}: {
  character: PresentCharacter;
  /** Part of the hidden-field key when the character has no id. */
  characterIndex: number;
  avatarMedia: string | null;
  onToggleCollapsed: () => void;
  onRemove: () => void;
  deleteMode?: boolean;
  /** Placement in the group that renders it: full-span in the grid, inset in the featured stack. */
  className?: string;
}) {
  const { t: localizeUi } = useUiTranslation();
  const { hiddenTrackerFields, hideMode = false } = useTrackerLockContext();
  const fieldOn = useCharacterTrackerFieldOn();
  const emojiOn = fieldOn("emoji");
  const name = visibleText(character.name, "character");
  // Hiding keeps the value, so the row applies the cards' rule itself.
  const moodHidden = isTrackerFieldHidden(
    hiddenTrackerFields,
    characterTrackerLockKey(character, characterIndex, "mood"),
  );
  const showMood = fieldOn("mood") && (!moodHidden || hideMode);
  const mood = showMood && typeof character.mood === "string" ? character.mood.trim() : "";
  const expandLabel = localizeUi("ui.trackerPanel.charactertrackerpanel.expandValue1", { value1: name });

  return (
    <div className={cn(ROW_CLASS, className)}>
      <button
        type="button"
        onClick={onToggleCollapsed}
        title={expandLabel}
        aria-label={expandLabel}
        aria-expanded={false}
        className={TOGGLE_CLASS}
      >
        <ChevronRight size="0.6875rem" className={CHEVRON_CLASS} aria-hidden="true" />
        <span className={AVATAR_CLASS} aria-hidden="true">
          {avatarMedia ? (
            <img src={avatarMedia} alt="" className="h-full w-full object-cover" draggable={false} />
          ) : (
            <span className="text-[length:var(--tracker-fs-0-625)] leading-[1.15]">
              {(emojiOn && character.emoji) || "?"}
            </span>
          )}
        </span>
        {/* Shown beside the avatar too: the avatar is usually a portrait, so the
            emoji is the only per-turn signal of state in the row. */}
        {emojiOn && (
          <span className="shrink-0 text-[length:var(--tracker-fs-0-6875)] leading-[1.15]" aria-hidden="true">
            {character.emoji || "?"}
          </span>
        )}
        <span className={NAME_CLASS}>{name}</span>
        {mood && <span className={MOOD_CLASS}>{mood}</span>}
      </button>
      {deleteMode && (
        <button
          type="button"
          onClick={onRemove}
          title={localizeUi("ui.trackerPanel.charactertrackercard.removeValue1", { value1: name })}
          aria-label={localizeUi("ui.trackerPanel.charactertrackercard.removeValue1", { value1: name })}
          className={REMOVE_BUTTON_CLASS}
        >
          <X size="0.65rem" />
        </button>
      )}
    </div>
  );
}
