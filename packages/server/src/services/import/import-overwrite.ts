// Replacing a library row from a native import file.
//
// Characters and personas are replaced in one update that keeps the previous card
// as a version snapshot, even with versioning off, because the import question
// promises the replacement can be undone. What the library owns rather than the
// card stays: the star, the versioning switch and the chats' Card Field
// Alternative picks. Presets keep their content in child rows instead, so
// replacing one means clearing what is there first. Nothing snapshots those,
// which is why the question that leads here has to say so. Lorebooks swap their
// rows inside the importer's own transaction.
//
// Updating or emptying rather than deleting is the point: the row keeps its id,
// so everything pointing at it stays pointed at it.

import { normalizeCardFieldAlternatives, type CardFieldAlternative, type CharacterData } from "@marinara-engine/shared";
import type { DB } from "../../db/connection.js";
import { createCharactersStorage, withCardUpdateQueue, type PersonaCardWrite } from "../storage/characters.storage.js";
import type { createPromptsStorage } from "../storage/prompts.storage.js";

type PromptsStorage = ReturnType<typeof createPromptsStorage>;

/**
 * The file's alternatives replace the card's of the same id and take over their chat picks. The card's alternatives
 * the file lacks stay, picks and all. `incoming` is null for a file without a list, which keeps the card's as it is.
 */
export function mergeCardFieldAlternatives(
  current: unknown,
  incoming: CardFieldAlternative[] | null,
): CardFieldAlternative[] {
  const kept = normalizeCardFieldAlternatives(current);
  if (!incoming) return kept;
  const previous = new Map(kept.map((alternative) => [alternative.id, alternative]));
  const incomingIds = new Set(incoming.map((alternative) => alternative.id));
  return [
    // A chat has at most one alternative per field, so picks move only to an alternative of the same field.
    ...incoming.map((alternative) => {
      const before = previous.get(alternative.id);
      return before?.field === alternative.field ? { ...alternative, chatIds: before.chatIds } : alternative;
    }),
    ...kept.filter((alternative) => !incomingIds.has(alternative.id)),
  ];
}

/** Replaces a character card with `data`, read from a native file; `carriesAlternatives` says whether it had a list. */
export function overwriteCharacterCard(
  db: DB,
  id: string,
  data: CharacterData,
  carriesAlternatives: boolean,
  options: { comment?: string; versionReason: string },
) {
  const storage = createCharactersStorage(db);
  return withCardUpdateQueue(id, () =>
    db.transaction(async () => {
      const current = await storage.getById(id);
      if (!current) return null;
      const extensions = (JSON.parse(current.data) as CharacterData).extensions ?? {};
      if (extensions.versioningEnabled === false) {
        await storage.createVersionSnapshot(id, {
          source: "import",
          reason: options.versionReason,
          createdAt: current.updatedAt,
        });
      }
      const incoming = carriesAlternatives ? (data.extensions.cardFieldAlternatives ?? []) : null;
      return storage.update(
        id,
        {
          ...data,
          extensions: {
            ...data.extensions,
            fav: extensions.fav === true,
            versioningEnabled: extensions.versioningEnabled !== false,
            cardFieldAlternatives: mergeCardFieldAlternatives(extensions.cardFieldAlternatives, incoming),
          },
        },
        undefined,
        { versionSource: "import", comment: options.comment, versionReason: options.versionReason },
      );
    }),
  );
}

/** The persona counterpart of `overwriteCharacterCard`. A persona has no star. */
export function overwritePersonaCard(
  db: DB,
  id: string,
  write: PersonaCardWrite,
  carriesAlternatives: boolean,
  versionReason: string,
) {
  const storage = createCharactersStorage(db);
  return withCardUpdateQueue(id, () =>
    db.transaction(async () => {
      // getPersona without a chat reads only the persona library, so a character card is never a target.
      const current = await storage.getPersona(id);
      if (!current) return null;
      const extensions = current.data.extensions ?? {};
      if (extensions.versioningEnabled === false) {
        await storage.createPersonaVersionSnapshot(id, {
          source: "import",
          reason: versionReason,
          createdAt: current.updatedAt,
        });
      }
      const { versioningEnabled: _fileSwitch, ...persona } = write.persona ?? {};
      void _fileSwitch;
      const incoming = carriesAlternatives ? (persona.cardFieldAlternatives ?? []) : null;
      return storage.updatePersona(
        id,
        {
          ...write,
          persona: {
            ...persona,
            cardFieldAlternatives: mergeCardFieldAlternatives(extensions.cardFieldAlternatives, incoming),
          },
        },
        { versionSource: "import", versionReason },
      );
    }),
  );
}

/**
 * Removes every section, group and choice block from a preset.
 *
 * The ordering arrays name ids that are about to stop existing, so they are
 * emptied here rather than left pointing at nothing until the import rewrites
 * them.
 */
export async function emptyPresetForOverwrite(storage: PromptsStorage, presetId: string): Promise<void> {
  const sections = (await storage.listSections(presetId)) as unknown as Array<{ id: string }>;
  for (const section of sections) {
    await storage.removeSection(section.id);
  }
  const groups = (await storage.listGroups(presetId)) as unknown as Array<{ id: string }>;
  for (const group of groups) {
    await storage.removeGroup(group.id);
  }
  const blocks = (await storage.listChoiceBlocksForPreset(presetId)) as unknown as Array<{ id: string }>;
  for (const block of blocks) {
    await storage.removeChoiceBlock(block.id);
  }
  await storage.update(presetId, { sectionOrder: [], groupOrder: [] });
}
