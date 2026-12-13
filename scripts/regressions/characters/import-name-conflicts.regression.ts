// Importing a name the library already holds asks rather than duplicating.
//
// Nothing in storage prevents a duplicate, so importing the same card twice has
// always produced two of it silently. This lane pins the three outcomes now on
// offer, and the one property that makes overwriting safe: the row is updated,
// not swapped, so its id survives and everything pointing at it stays attached.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "marinara-import-conflicts-"));
process.env.DATA_DIR = dataDir;
process.env.FILE_STORAGE_DIR = join(dataDir, "storage");
process.env.NODE_ENV = "test";
process.env.MARINARA_LITE = "true";

let app: { close(): Promise<void>; inject(options: Record<string, unknown>): Promise<any> } | null = null;

try {
  const { buildApp } = await import("../../../packages/server/src/app.js");
  app = await buildApp();
  await app.ready();

  const post = async (url: string, payload: unknown) => {
    const response = await app!.inject({ method: "POST", url, payload });
    return { status: response.statusCode, body: response.json() };
  };
  const get = async (url: string) => {
    const response = await app!.inject({ method: "GET", url });
    return { status: response.statusCode, body: response.json() };
  };

  const card = (name: string, description: string) => ({
    name,
    description,
    personality: "",
    scenario: "",
    first_mes: "Hello",
    mes_example: "",
  });

  const conflictsFor = async (candidates: unknown) =>
    (await post("/api/import/name-conflicts", { candidates })).body.conflicts as Array<Record<string, unknown>>;

  const characterRows = async () => {
    const list = await get("/api/characters?limit=500");
    return list.body.items as Array<Record<string, unknown>>;
  };
  // A row carries its card as a JSON string, so the name is inside it.
  const cardOf = (row: Record<string, unknown>) =>
    (typeof row.data === "string" ? JSON.parse(row.data) : (row.data ?? {})) as Record<string, unknown>;
  const namedMari = (rows: Array<Record<string, unknown>>) => rows.filter((row) => cardOf(row).name === "Mari");

  // A first import collides with nothing
  {
    assert.deepEqual(
      await conflictsFor([{ kind: "character", name: "Mari" }]),
      [],
      "an empty library conflicts with nothing",
    );
    const created = await post("/api/import/st-character", card("Mari", "original"));
    assert.equal(created.body.success, true, "the first import succeeds");
  }

  // The second one is reported, and says whether it could be undone
  {
    const [conflict] = await conflictsFor([{ kind: "character", name: "Mari", ref: "mari.json" }]);
    assert.ok(conflict, "a name already in the library is reported");
    assert.equal(conflict.kind, "character", "the kind comes back with the match");
    assert.equal(conflict.existingName, "Mari", "so does the stored spelling");
    assert.equal(conflict.ref, "mari.json", "the caller reference is echoed so it can match the answer");
    assert.equal(conflict.recoverable, true, "a character overwrite is recoverable from version history");
    assert.ok(typeof conflict.existingId === "string" && conflict.existingId, "and the row it would replace");
  }

  // Case and surrounding space are the same name to a person
  {
    const conflicts = await conflictsFor([
      { kind: "character", name: "  mari " },
      { kind: "character", name: "Mari the Second" },
    ]);
    assert.equal(conflicts.length, 1, "only the name that matches is reported");
    assert.equal(conflicts[0]?.name, "  mari ", "the incoming spelling is preserved in the answer");
  }

  // Importing anyway still makes a second one, which is what it always did
  {
    await post("/api/import/st-character", card("Mari", "second"));
    assert.equal(namedMari(await characterRows()).length, 2, "importing without answering leaves both");
  }

  // Overwriting replaces one instead of adding a third
  {
    const [conflict] = await conflictsFor([{ kind: "character", name: "Mari" }]);
    const targetId = conflict!.existingId as string;

    // A chat pointed at the character proves the row is updated rather than
    // swapped: a delete and recreate would orphan this.
    const chat = await post("/api/chats", { name: "With Mari", mode: "roleplay", characterIds: [targetId] });
    assert.equal(chat.status, 200, "a chat can be attached to the character about to be replaced");

    const replaced = await post("/api/import/st-character", { ...card("Mari", "replacement"), overwriteId: targetId });
    assert.equal(replaced.body.success, true, "the overwrite succeeds");

    const rows = await characterRows();
    assert.equal(namedMari(rows).length, 2, "overwriting replaces one rather than adding a third");

    const target = rows.find((row) => row.id === targetId);
    assert.ok(target, "the replaced row keeps its id");
    assert.equal(cardOf(target!).description, "replacement", "and carries the imported content");

    const versions = await get("/api/characters/" + targetId + "/versions");
    const versionRows = (Array.isArray(versions.body) ? versions.body : (versions.body.versions ?? [])) as Array<
      Record<string, unknown>
    >;
    assert.ok(versionRows.length > 0, "the card it replaced is recoverable from version history");
  }

  // A target that vanished imports as new rather than failing
  {
    const orphaned = await post("/api/import/st-character", {
      ...card("Ghost", "no such target"),
      overwriteId: "character-that-does-not-exist",
    });
    assert.equal(orphaned.body.success, true, "the user asked for this card either way");
    const [conflict] = await conflictsFor([{ kind: "character", name: "Ghost" }]);
    assert.ok(conflict, "and it landed in the library");
  }

  // Lorebooks say they cannot be undone
  {
    await post("/api/import/st-lorebook", {
      name: "Field Notes",
      entries: [{ keys: ["north"], content: "The north road" }],
    });
    const [conflict] = await conflictsFor([{ kind: "lorebook", name: "Field Notes" }]);
    assert.ok(conflict, "a second lorebook of the same name is reported");
    assert.equal(conflict.recoverable, false, "and says so, because nothing snapshots a lorebook");
  }

  // Kinds do not collide with each other
  {
    const conflicts = await conflictsFor([
      { kind: "lorebook", name: "Mari" },
      { kind: "persona", name: "Field Notes" },
      { kind: "preset", name: "Mari" },
    ]);
    assert.deepEqual(conflicts, [], "a character named Mari is not a lorebook named Mari");
  }

  // Characters and personas share one table, and each matches only its own library
  {
    const created = await post("/api/characters/personas", { name: "Nori", description: "the persona" });
    assert.equal(created.status, 200, "a persona can be made");
    const personaId = created.body.id as string;

    assert.deepEqual(
      await conflictsFor([{ kind: "character", name: "Nori" }]),
      [],
      "a persona named Nori is not a character named Nori",
    );
    const [personaConflict] = await conflictsFor([{ kind: "persona", name: "Nori" }]);
    assert.equal(personaConflict?.existingId, personaId, "but it is a persona named Nori");

    const imported = await post("/api/import/st-character", {
      ...card("Nori", "the character"),
      overwriteId: personaId,
    });
    assert.equal(imported.body.success, true, "a character overwrite aimed at a persona imports as new");
    const persona = await get("/api/characters/personas/" + personaId);
    assert.equal(persona.body.description, "the persona", "and leaves the persona as it was");
    const [characterConflict] = await conflictsFor([{ kind: "character", name: "Nori" }]);
    assert.ok(characterConflict && characterConflict.existingId !== personaId, "the new card is a character");
  }

  // A persona card checks names against personas, and Replace overwrites that persona in place
  {
    const upload = async (url: string, filename: string, payload: unknown, fields: Record<string, string> = {}) => {
      const form = new FormData();
      form.append("files", new Blob([JSON.stringify(payload)], { type: "application/json" }), filename);
      for (const [name, value] of Object.entries(fields)) form.append(name, value);
      const request = new Request("http://localhost/", { method: "POST", body: form });
      const response = await app!.inject({
        method: "POST",
        url,
        payload: Buffer.from(await request.arrayBuffer()),
        headers: { "content-type": request.headers.get("content-type")! },
      });
      assert.equal(response.statusCode, 200, response.body);
      return response.json().results[0] as Record<string, any>;
    };

    await post("/api/import/st-character", card("Kestrel", "the character"));
    const characterOnly = await upload(
      "/api/import/st-character/inspect?library=persona",
      "kestrel.json",
      card("Kestrel", "a persona"),
    );
    assert.equal(characterOnly.conflict, undefined, "a persona card does not collide with a character of its name");

    const persona = await post("/api/characters/personas", { name: "Tamsin", description: "the persona" });
    const personaId = persona.body.id as string;
    await post("/api/import/st-character", card("Tamsin", "the character"));
    const inspected = await upload(
      "/api/import/st-character/inspect?library=persona",
      "tamsin.json",
      card("Tamsin", "replacement"),
    );
    assert.equal(inspected.conflict?.kind, "persona", "a persona card collides with the persona of its name");
    assert.equal(inspected.conflict?.existingId, personaId, "and not with the character of that name");

    const replaced = await upload(
      "/api/import/st-character/batch?library=persona",
      "tamsin.json",
      card("Tamsin", "replacement"),
      { overwriteTargets: JSON.stringify([{ filename: "tamsin.json", existingId: personaId }]) },
    );
    assert.equal(replaced.success, true, "the persona Replace succeeds");
    assert.equal(replaced.characterId, personaId, "and keeps the persona's id");
    const saved = (await get("/api/characters/personas/" + personaId)).body;
    assert.equal(saved.description, "replacement", "the persona carries the card's content");
    const personas = (await get("/api/characters/personas/list")).body as Array<Record<string, unknown>>;
    assert.equal(personas.filter((row) => row.name === "Tamsin").length, 1, "no second persona is added");
    const versions = (await get("/api/characters/personas/" + personaId + "/versions")).body as unknown[];
    assert.ok(versions.length > 0, "the replaced persona is recoverable from version history");
    const tamsins = (await characterRows()).filter((row) => cardOf(row).name === "Tamsin");
    assert.equal(tamsins.length, 1, "the character list holds only the character of that name");
    assert.equal(cardOf(tamsins[0]!).description, "the character", "and leaves it untouched");
  }

  // A native file replaces the card but not what the library owns: the star, the versioning
  // switch and the chats' alternative picks. The replaced card is always in version history.
  {
    const { characterDataSchema } = await import("../../../packages/shared/src/index.js");
    const { mergeCardFieldAlternatives } =
      await import("../../../packages/server/src/services/import/import-overwrite.js");
    const alternative = (id: string, field: string, value: string, chatIds: string[] = []) => ({
      id,
      field,
      value,
      chatIds,
    });
    const versionCount = async (url: string) => ((await get(url + "/versions")).body as unknown[]).length;
    const nativeImport = async (envelope: unknown, overwriteId: string) => {
      const imported = await post("/api/import/marinara", { ...(envelope as object), overwriteId });
      assert.equal(imported.body.success, true, "the native overwrite succeeds");
      assert.equal(imported.body.id, overwriteId, "and replaces the target in place");
    };

    const created = await post("/api/characters", {
      data: characterDataSchema.parse({
        name: "Ilse",
        description: "original",
        extensions: {
          fav: true,
          cardFieldAlternatives: [
            alternative("shared", "description", "mine", ["chat-a"]),
            alternative("local", "appearance", "short hair", ["chat-a"]),
          ],
        },
      }),
    });
    const id = created.body.id as string;
    const url = "/api/characters/" + id;
    const exported = (await get(url + "/export")).body;
    const stored = async () => JSON.parse((await get(url)).body.data);

    const file = structuredClone(exported);
    file.data.data.description = "replaced";
    file.data.data.extensions.fav = false;
    file.data.data.extensions.cardFieldAlternatives = [
      alternative("shared", "description", "from the file"),
      alternative("added", "personality", "from the file too"),
    ];
    await nativeImport(file, id);
    let card = await stored();
    assert.equal(card.description, "replaced", "card fields come from the file");
    assert.equal(card.extensions.fav, true, "the star is the library's, not the file's");
    assert.deepEqual(
      card.extensions.cardFieldAlternatives,
      [
        alternative("shared", "description", "from the file", ["chat-a"]),
        alternative("added", "personality", "from the file too"),
        alternative("local", "appearance", "short hair", ["chat-a"]),
      ],
      "the file's alternatives replace same-id ones and keep their picks; ones the file lacks stay",
    );

    const keyless = structuredClone(exported);
    delete keyless.data.data.extensions.cardFieldAlternatives;
    delete keyless.data.data.extensions.fav;
    await nativeImport(keyless, id);
    card = await stored();
    assert.equal(card.extensions.cardFieldAlternatives.length, 3, "a file without a list keeps the card's");
    assert.equal(card.extensions.fav, true, "a file without a star keeps the card's");

    await app!.inject({ method: "PATCH", url, payload: { data: { extensions: { versioningEnabled: false } } } });
    const before = await versionCount(url);
    const versioned = structuredClone(exported);
    versioned.data.data.description = "replaced again";
    versioned.data.data.extensions.versioningEnabled = true;
    await nativeImport(versioned, id);
    assert.equal(await versionCount(url), before + 1, "with versioning off the replaced card is still kept");
    assert.equal((await stored()).extensions.versioningEnabled, false, "and the switch stays off");

    const persona = await post("/api/characters/personas", {
      name: "Wren",
      description: "original",
      cardFieldAlternatives: [alternative("shared", "description", "mine", ["chat-a"])],
    });
    const personaId = persona.body.id as string;
    const personaUrl = "/api/characters/personas/" + personaId;
    const personaFile = (await get(personaUrl + "/export")).body;
    personaFile.data.description = "replaced";
    personaFile.data.versioningEnabled = false;
    personaFile.data.cardFieldAlternatives = [alternative("shared", "description", "from the file")];
    await nativeImport(personaFile, personaId);
    let saved = (await get(personaUrl)).body;
    assert.equal(saved.description, "replaced", "persona fields come from the file");
    assert.equal(saved.versioningEnabled, true, "the persona's versioning switch is the library's");
    assert.deepEqual(
      saved.cardFieldAlternatives,
      [alternative("shared", "description", "from the file", ["chat-a"])],
      "a persona alternative keeps its picks",
    );

    await app!.inject({ method: "PATCH", url: personaUrl, payload: { versioningEnabled: false } });
    const personaBefore = await versionCount(personaUrl);
    delete personaFile.data.cardFieldAlternatives;
    personaFile.data.description = "replaced again";
    await nativeImport(personaFile, personaId);
    saved = (await get(personaUrl)).body;
    assert.equal(await versionCount(personaUrl), personaBefore + 1, "a persona with versioning off is kept too");
    assert.equal(saved.cardFieldAlternatives.length, 1, "and a file without a list keeps the persona's");

    assert.deepEqual(
      mergeCardFieldAlternatives(
        [alternative("moved", "description", "mine", ["chat-a"]), alternative("other", "appearance", "x", ["chat-a"])],
        [alternative("moved", "appearance", "now an appearance")],
      ),
      [alternative("moved", "appearance", "now an appearance"), alternative("other", "appearance", "x", ["chat-a"])],
      "a pick never follows an alternative into another field, where the chat may already have one",
    );
  }

  // A malformed request is refused rather than guessed at
  {
    const bad = await post("/api/import/name-conflicts", { candidates: "Mari" });
    assert.equal(bad.status, 400, "candidates must be a list");
    const ignored = await conflictsFor([{ kind: "chat", name: "Mari" }, { name: "Mari" }, null, { kind: "character" }]);
    assert.deepEqual(ignored, [], "entries that name no importable kind are skipped, not thrown");
  }

  console.info("Import name conflicts regression passed.");
} finally {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
}
