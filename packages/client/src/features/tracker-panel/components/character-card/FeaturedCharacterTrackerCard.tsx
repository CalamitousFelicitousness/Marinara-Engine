import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { characterStatTrackerLockKey, characterTrackerLockKey, type PresentCharacter } from "@marinara-engine/shared";
import type {
  TrackerPanelSide,
  TrackerPanelSizeProfile,
  TrackerStatDisplayMode,
  TrackerThoughtBubbleDisplay,
} from "../../../../stores/ui.store";
import { cn } from "../../../../lib/utils";
import { useRenderTimer } from "../../../../lib/perf-diagnostics";
import type { StatIconLookup } from "../../hooks/use-stat-icons";
import { visibleText } from "../../lib/tracker-display";
import { useCharacterCardMutations } from "../../hooks/use-character-card-mutations";
import { CharacterCardSections } from "./CharacterCardSections";
import { useTrackerWindow } from "../TrackerWindowContext";
import {
  TRACKER_PROFILE_PORTRAIT_MEDIA_STAGE_REM,
  TRACKER_PROFILE_PORTRAIT_ROOMY_MEDIA_STAGE_REM,
  TRACKER_PROFILE_PORTRAIT_FRAME_STAGE_MIN_CLASS,
} from "../../lib/tracker-panel.constants";
import {
  TRACKER_PROFILE_GRID_CLASS,
  TRACKER_PROFILE_GRID_CLASS_BY_PORTRAIT_SIDE,
  TRACKER_PROFILE_DETAILS_SEAM_BORDER_CLASS_BY_SIDE,
  TRACKER_PROFILE_ORDER_CLASS_BY_SIDE,
  getOppositeTrackerProfileSide,
  getTrackerProfilePortraitSide,
} from "../../lib/tracker-profile-layout";
import { getTrackerStatDensity, shouldRenderStatGauges, trackerStatStackHeight } from "../../lib/tracker-stat-layout";
import { getCharacterAmbienceStyle, type TrackerProfileColors } from "../../lib/tracker-profile-style";
import { StatList } from "../controls/StatList";
import {
  TRACKER_PROFILE_BODY_BOTTOM_RULE_CLASS,
  TRACKER_PROFILE_BODY_TONE_OVERLAY_CLASS,
  TRACKER_PROFILE_CARD_FRAME_CLASS,
  TRACKER_PROFILE_MATERIAL_PANEL_CLASS,
  TRACKER_PROFILE_SURFACE_TEXTURE_CLASS,
  TRACKER_PROFILE_SURFACE_TOP_RULE_CLASS,
  TrackerProfileDisplayWash,
  TrackerProfileEdgeHighlight,
  TrackerReadabilityVeil,
} from "../controls/TrackerProfileChrome";
import { FeaturedFieldList } from "./FeaturedCharacterFields";
import { FeaturedCharacterNameplate } from "./FeaturedCharacterNameplate";
import { FeaturedCharacterPortrait } from "./FeaturedCharacterPortrait";
import { ExternalThoughtBubble, InlineThoughtBubble } from "./CharacterThoughtBubbles";
import { useCharacterTrackerFieldOn, useTrackerLockContext } from "../TrackerLockContext";
import { useTranslation as useUiTranslation } from "react-i18next";

const FEATURED_CARD_CLASS = cn(
  TRACKER_PROFILE_CARD_FRAME_CLASS,
  "group/character mx-1 hover:border-[var(--foreground)]/20",
);
const FEATURED_COCKPIT_SHELF_CLASS = cn(
  "pointer-events-none absolute inset-x-0 top-5 z-0 h-[9rem] overflow-hidden border-b border-[color-mix(in_srgb,var(--tracker-profile-dialogue-border)_42%,transparent)] shadow-[inset_0_9px_16px_color-mix(in_srgb,var(--background)_18%,transparent),inset_0_-10px_18px_color-mix(in_srgb,var(--background)_38%,transparent)] @min-[380px]:h-[10.5rem]",
  TRACKER_PROFILE_MATERIAL_PANEL_CLASS,
);
const FEATURED_REMOVE_BUTTON_CLASS =
  "rounded p-1 text-[var(--destructive)] transition-all hover:bg-[var(--destructive)]/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--border)] active:scale-90";
const FEATURED_PORTRAIT_COLUMN_CLASS = "relative z-[1] min-w-0 self-start";
const FEATURED_PORTRAIT_ANCHOR_CLASS = "relative min-w-0";
const FEATURED_DETAILS_COLUMN_CLASS =
  "relative z-[1] flex min-h-0 min-w-0 flex-col self-start border-[color-mix(in_srgb,var(--tracker-profile-dialogue-border)_46%,transparent)]";
const FEATURED_DETAILS_FIELDS_CLASS = "relative min-h-0 flex-1";
const FEATURED_DOCKED_THOUGHT_CLASS = "relative z-[2] order-3 col-span-full mx-1 mb-1 mt-1 shrink-0";
const FEATURED_DOCKED_THOUGHT_SURFACE_CLASS = "scrollbar-hide overflow-hidden";
const FEATURED_STAT_BAND_CLASS = "order-4 col-span-full mt-0 rounded-b-[5px]";
const FEATURED_STAT_SHELF_CLASS =
  "group/statbox relative isolate flex min-h-0 flex-col overflow-x-hidden border-t border-[color-mix(in_srgb,var(--tracker-profile-dialogue-border)_38%,transparent)] bg-[image:var(--tracker-profile-material)] p-1 shadow-[inset_0_1px_0_color-mix(in_srgb,var(--foreground)_4%,transparent),inset_0_8px_14px_color-mix(in_srgb,var(--background)_22%,transparent)] [background-blend-mode:var(--tracker-profile-material-blend)] before:pointer-events-none before:absolute before:inset-x-3 before:top-0 before:z-[1] before:h-px before:bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--tracker-profile-dialogue-border)_34%,transparent),transparent)] before:opacity-55 before:content-['']";
/**
 * Bar mode is a scrolling list, so it caps the band to keep the card readable.
 * Gauge mode wraps into rows instead, and a cap there just moves the clipping
 * from the right edge to the bottom one: the second row scrolled out of sight.
 */
const FEATURED_STAT_SHELF_SCROLL_CLASS = "max-h-[7.75rem] @min-[380px]:max-h-[9.25rem]";
export function FeaturedCharacterTrackerCard({
  character,
  spriteCharacterId,
  spriteExpression,
  expressionSpritesEnabled,
  characterPicture,
  profileColors,
  trackerPanelSide,
  trackerPanelSizeProfile,
  thoughtBubbleDisplay,
  statDisplayMode,
  resolveStatIcon,
  dockedThoughtsAlwaysVisible,
  onUpdate,
  onRemove,
  characterIndex,
  deleteMode,
  addMode,
  onToggleFeatured,
  onToggleCollapsed,
  onUploadAvatar,
  onGeneratePortrait,
  onRevertScenePortrait,
}: {
  character: PresentCharacter;
  spriteCharacterId?: string | null;
  spriteExpression?: string;
  expressionSpritesEnabled: boolean;
  characterPicture?: string | null;
  profileColors?: TrackerProfileColors | null;
  trackerPanelSide: TrackerPanelSide;
  trackerPanelSizeProfile: TrackerPanelSizeProfile;
  thoughtBubbleDisplay: TrackerThoughtBubbleDisplay;
  statDisplayMode: TrackerStatDisplayMode;
  resolveStatIcon: StatIconLookup;
  dockedThoughtsAlwaysVisible: boolean;
  onUpdate: (character: PresentCharacter) => void;
  onRemove: () => void;
  characterIndex: number;
  deleteMode: boolean;
  addMode: boolean;
  onToggleFeatured?: () => void;
  onToggleCollapsed?: () => void;
  onUploadAvatar?: () => void;
  onGeneratePortrait?: (includeOutfit: boolean) => Promise<void>;
  onRevertScenePortrait?: () => void;
}) {
  useRenderTimer(`tracker-featured:${characterIndex}`); // [#3104 diagnostic]
  const { t: localizeUi } = useUiTranslation();
  const trackerWindow = useTrackerWindow();
  const trackerDocument = trackerWindow.document;
  const { hideMode = false, lockMode } = useTrackerLockContext();
  const fieldOn = useCharacterTrackerFieldOn();
  const thoughtAnchorRef = useRef<HTMLDivElement | null>(null);
  const thoughtBubbleRef = useRef<HTMLDivElement | null>(null);
  const thoughtControlRef = useRef<HTMLButtonElement | null>(null);
  const [thoughtsOpen, setThoughtsOpen] = useState(false);
  const mutations = useCharacterCardMutations({ character, characterIndex, onUpdate });
  const characterStats = fieldOn("stats") && Array.isArray(character.stats) ? character.stats : [];
  const featuredStatColumnHeightRem =
    trackerPanelSizeProfile === "expanded"
      ? TRACKER_PROFILE_PORTRAIT_ROOMY_MEDIA_STAGE_REM
      : TRACKER_PROFILE_PORTRAIT_MEDIA_STAGE_REM;
  const characterStatDensity = getTrackerStatDensity(characterStats.length, addMode, featuredStatColumnHeightRem);
  const characterStatsOverflowPortrait =
    trackerStatStackHeight(characterStats.length, "tight", addMode) > featuredStatColumnHeightRem;
  const thoughtsHidden = mutations.isFieldHidden("thoughts");
  const toggleThoughtsHidden = () => mutations.toggleFieldHidden("thoughts");
  const hasThoughtsControl = fieldOn("thoughts") && (!thoughtsHidden || hideMode);
  const hasCharacterStatBlock = fieldOn("stats") && (characterStats.length > 0 || addMode);
  const renderCharacterGauges = shouldRenderStatGauges(statDisplayMode, addMode, deleteMode, lockMode);
  const featuredPortraitSide = getTrackerProfilePortraitSide(trackerPanelSide);
  const featuredDetailsSide = getOppositeTrackerProfileSide(featuredPortraitSide);

  const useInlineThoughtBubble = thoughtBubbleDisplay === "inline";
  const showDockedThoughts =
    hasThoughtsControl && useInlineThoughtBubble && (dockedThoughtsAlwaysVisible || thoughtsOpen);
  const showFloatingThoughts = hasThoughtsControl && !useInlineThoughtBubble && thoughtsOpen;
  const thoughtsVisible = showDockedThoughts || showFloatingThoughts;
  const canToggleThoughts = hasThoughtsControl && !(useInlineThoughtBubble && dockedThoughtsAlwaysVisible);

  useEffect(() => {
    if (!hasThoughtsControl) setThoughtsOpen(false);
  }, [hasThoughtsControl]);

  useEffect(() => {
    if (!thoughtsOpen || useInlineThoughtBubble) return;

    let queuedClose: number | undefined;
    const isInsideThoughtSurface = (target: EventTarget | null) => {
      const TrackerNode = trackerDocument.defaultView?.Node;
      if (!TrackerNode || !(target instanceof TrackerNode)) return false;
      return !!(
        thoughtAnchorRef.current?.contains(target) ||
        thoughtBubbleRef.current?.contains(target) ||
        thoughtControlRef.current?.contains(target)
      );
    };
    const closeAfterCurrentBlur = () => {
      if (queuedClose !== undefined) trackerWindow.clearTimeout(queuedClose);
      queuedClose = trackerWindow.setTimeout(() => {
        setThoughtsOpen(false);
      }, 0);
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (!isInsideThoughtSurface(event.target)) closeAfterCurrentBlur();
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (!isInsideThoughtSurface(event.target)) setThoughtsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setThoughtsOpen(false);
    };

    trackerDocument.addEventListener("pointerdown", handlePointerDown, true);
    trackerDocument.addEventListener("focusin", handleFocusIn, true);
    trackerDocument.addEventListener("keydown", handleKeyDown, true);
    return () => {
      if (queuedClose !== undefined) trackerWindow.clearTimeout(queuedClose);
      trackerDocument.removeEventListener("pointerdown", handlePointerDown, true);
      trackerDocument.removeEventListener("focusin", handleFocusIn, true);
      trackerDocument.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [thoughtsOpen, trackerDocument, trackerWindow, useInlineThoughtBubble]);

  return (
    <article
      data-tracker-size-profile={trackerPanelSizeProfile}
      className={FEATURED_CARD_CLASS}
      style={getCharacterAmbienceStyle(character, profileColors)}
    >
      <div className={TRACKER_PROFILE_BODY_TONE_OVERLAY_CLASS} />
      <TrackerReadabilityVeil strength="strong" />
      <TrackerProfileDisplayWash />
      <div className={TRACKER_PROFILE_BODY_BOTTOM_RULE_CLASS} />
      <TrackerProfileEdgeHighlight className="opacity-45" showBottom={false} />

      {deleteMode && (
        <div className="absolute right-1 top-1 z-10">
          <button
            type="button"
            onClick={onRemove}
            className={FEATURED_REMOVE_BUTTON_CLASS}
            title={localizeUi("ui.trackerPanel.charactertrackercard.removeCharacter")}
            aria-label={localizeUi("ui.trackerPanel.charactertrackercard.removeValue1", {
              // PresentCharacter.name is typed string but arrives as agent JSON,
              // so an omitted name would crash this render. The compact card
              // already guards the same label through visibleText.
              value1: visibleText(character.name, localizeUi("ui.noodle.noodlehome.character")),
            })}
          >
            <X size="0.6875rem" />
          </button>
        </div>
      )}

      <div
        className={cn(
          TRACKER_PROFILE_GRID_CLASS,
          deleteMode && "pr-5",
          TRACKER_PROFILE_GRID_CLASS_BY_PORTRAIT_SIDE[featuredPortraitSide],
        )}
      >
        <FeaturedCharacterNameplate
          character={character}
          onUpdate={onUpdate}
          thoughtsOpen={thoughtsVisible}
          thoughtButtonRef={thoughtControlRef}
          thoughtControlSide={featuredPortraitSide}
          onToggleThoughts={canToggleThoughts ? () => setThoughtsOpen((open) => !open) : undefined}
          onToggleFeatured={onToggleFeatured}
          onToggleCollapsed={onToggleCollapsed}
          characterIndex={characterIndex}
        />
        <div aria-hidden="true" className={FEATURED_COCKPIT_SHELF_CLASS}>
          <div className={TRACKER_PROFILE_SURFACE_TEXTURE_CLASS} />
          <div className={TRACKER_PROFILE_SURFACE_TOP_RULE_CLASS} />
        </div>

        <div className={cn(FEATURED_PORTRAIT_COLUMN_CLASS, TRACKER_PROFILE_ORDER_CLASS_BY_SIDE[featuredPortraitSide])}>
          <div ref={thoughtAnchorRef} className={FEATURED_PORTRAIT_ANCHOR_CLASS}>
            <FeaturedCharacterPortrait
              character={character}
              spriteCharacterId={spriteCharacterId}
              spriteExpression={spriteExpression}
              expressionSpritesEnabled={expressionSpritesEnabled}
              characterPicture={characterPicture}
              outsideSide={featuredPortraitSide}
              onUploadAvatar={onUploadAvatar}
              onGeneratePortrait={onGeneratePortrait}
              onRevertScenePortrait={onRevertScenePortrait}
              onPortraitFocusChange={(portraitFocusX, portraitFocusY, portraitZoom) =>
                onUpdate({ ...character, portraitFocusX, portraitFocusY, portraitZoom })
              }
            />
          </div>
        </div>

        <div
          className={cn(
            FEATURED_DETAILS_COLUMN_CLASS,
            TRACKER_PROFILE_PORTRAIT_FRAME_STAGE_MIN_CLASS,
            TRACKER_PROFILE_ORDER_CLASS_BY_SIDE[featuredDetailsSide],
            TRACKER_PROFILE_DETAILS_SEAM_BORDER_CLASS_BY_SIDE[featuredDetailsSide],
          )}
        >
          <div className={FEATURED_DETAILS_FIELDS_CLASS}>
            <FeaturedFieldList
              character={character}
              onUpdate={onUpdate}
              sizeProfile={trackerPanelSizeProfile}
              characterIndex={characterIndex}
            />
          </div>
        </div>

        {showDockedThoughts && (
          <InlineThoughtBubble
            bubbleRef={thoughtBubbleRef}
            value={character.thoughts}
            onSave={(thoughts) => onUpdate({ ...character, thoughts: thoughts || null })}
            className={FEATURED_DOCKED_THOUGHT_CLASS}
            surfaceClassName={FEATURED_DOCKED_THOUGHT_SURFACE_CLASS}
            lockKey={characterTrackerLockKey(character, characterIndex, "thoughts")}
            hidden={thoughtsHidden}
            hideMode={hideMode}
            onToggleHidden={toggleThoughtsHidden}
          />
        )}

        {hasCharacterStatBlock && (
          <div
            className={cn(
              FEATURED_STAT_SHELF_CLASS,
              renderCharacterGauges ? "p-px" : FEATURED_STAT_SHELF_SCROLL_CLASS,
              renderCharacterGauges || characterStatsOverflowPortrait ? "overflow-y-auto" : "overflow-y-hidden",
              FEATURED_STAT_BAND_CLASS,
            )}
          >
            <div className="relative z-[2]">
              <StatList
                stats={characterStats}
                onUpdate={(stats) => onUpdate({ ...character, stats })}
                onAdd={mutations.addCharacterStat}
                deleteMode={deleteMode}
                addMode={addMode}
                density={characterStatDensity}
                visualTone="instrument"
                displayMode={statDisplayMode}
                resolveIcon={(stat, occurrence) =>
                  resolveStatIcon.resolveCharacterStatIcon(character, characterIndex, stat.name, occurrence)
                }
                onSetIcon={(stat, occurrence, icon) =>
                  resolveStatIcon.setCharacterStatIcon(character, characterIndex, stat.name, occurrence, icon)
                }
                onRemapIcons={(previousStats, nextStats, previousIndexForNext) =>
                  resolveStatIcon.remapCharacterStatIcons(
                    character,
                    characterIndex,
                    previousStats,
                    nextStats,
                    previousIndexForNext,
                  )
                }
                getLockKey={(statIndex, field, stat) =>
                  characterStatTrackerLockKey(character, characterIndex, stat ?? statIndex, field, statIndex)
                }
              />
            </div>
          </div>
        )}
      </div>

      {showFloatingThoughts && (
        <ExternalThoughtBubble
          anchorRef={thoughtAnchorRef}
          bubbleRef={thoughtBubbleRef}
          value={character.thoughts}
          onSave={(thoughts) => onUpdate({ ...character, thoughts: thoughts || null })}
          panelSide={trackerPanelSide}
          lockKey={characterTrackerLockKey(character, characterIndex, "thoughts")}
          hidden={thoughtsHidden}
          hideMode={hideMode}
          onToggleHidden={toggleThoughtsHidden}
        />
      )}

      <CharacterCardSections
        character={character}
        characterIndex={characterIndex}
        mutations={mutations}
        variant="featured"
        deleteMode={deleteMode}
        addMode={addMode}
        readable={trackerPanelSizeProfile === "expanded"}
      />
    </article>
  );
}
