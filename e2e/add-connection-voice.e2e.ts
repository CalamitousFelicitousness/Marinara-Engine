import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { openJobSettings, openJobsPage } from "./connections-panel.js";
import { seedUIState } from "./ui-state-fixture.js";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;

test("Add models for an old ElevenLabs row opens the Voice job picker instead of a blank modal", async ({
  page,
  request,
}, info) => {
  const response = await request.post("/api/connections", {
    data: {
      name: "ElevenLabs voice regression",
      provider: "audio",
      audioSource: "elevenlabs",
      baseUrl: "https://api.elevenlabs.io",
      apiKey: "",
      model: "eleven_multilingual_v2",
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const row = (await response.json()) as { id: string; accountId: string };
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await seedUIState(page, { hasCompletedOnboarding: true, sidebarOpen: false, rightPanelOpen: false });
    await page.addInitScript((value) => localStorage.setItem("marinara:whats-new:seen-version", value), version);
    await page.route("**/api/connections/*/models*", (route) =>
      route.fulfill({
        json: {
          models: [
            { id: "eleven_multilingual_v2", name: "Eleven Multilingual v2" },
            { id: "eleven_v3", name: "Eleven v3" },
          ],
        },
      }),
    );
    await page.goto("/");
    await page.evaluate(async (accountId) => {
      const { openAddModels } = await import("/src/lib/add-connection.ts" as string);
      openAddModels({ accountId });
    }, row.accountId);
    // #16: an old Voice row has no models to add; the Voice job's picker opens, not the Model window.
    const picker = page.getByRole("dialog", { name: "Model for Voice" });
    await expect(picker).toBeVisible();
    // The picker browses the account's TTS catalog (ids like eleven_v3), not only its saved row.
    await expect(picker.locator('[data-switcher-entry="eleven_v3"]').filter({ visible: true })).toBeVisible();
    await expect(page.locator("[data-add-connection-step]")).toHaveCount(0);
    expect(
      await page.evaluate(async () => {
        const { useUIStore } = await import("/src/stores/ui.store.ts" as string);
        return useUIStore.getState().connectionDetailId;
      }),
    ).toBeNull();
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: info.outputPath(`elevenlabs-voice-picker-${width}.png`) });
    }
    expect(errors).toEqual([]);
  } finally {
    await request.delete(`/api/connections/${row.id}`);
    await request.delete(`/api/connection-accounts/${row.accountId}`);
  }
});


test("A voice job with Text to Speech off offers Turn on", async ({ page, request }) => {
  const response = await request.post("/api/connections", {
    data: {
      name: "ElevenLabs off regression",
      provider: "audio",
      audioSource: "elevenlabs",
      baseUrl: "https://api.elevenlabs.io",
      apiKey: "",
      model: "eleven_multilingual_v2",
      defaultForAgents: true,
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const row = (await response.json()) as { id: string; accountId: string };
  const original = await (await request.get("/api/tts/config")).json();
  try {
    const off = await request.put("/api/tts/config", { data: { ...original, enabled: false } });
    expect(off.ok(), await off.text()).toBeTruthy();
    await seedUIState(page, {
      hasCompletedOnboarding: true,
      sidebarOpen: false,
      rightPanelOpen: true,
      rightPanel: "connections",
      connectionsCollapsed: [],
    });
    await page.addInitScript((value) => localStorage.setItem("marinara:whats-new:seen-version", value), version);
    await page.goto("/");
    // Speech switched off with a voice connection set is a problem: Voice is a row on the Jobs page with its fix.
    const voice = (await openJobsPage(page)).locator('[data-defaults-role="voice"]');
    await voice.getByRole("button", { name: "Turn on", exact: true }).click();
    await expect.poll(async () => (await (await request.get("/api/tts/config")).json()).enabled).toBe(true);
  } finally {
    await request.put("/api/tts/config", { data: original });
    await request.delete(`/api/connections/${row.id}`);
    await request.delete(`/api/connection-accounts/${row.accountId}`);
  }
});

test("a Voice pick whose save fails says so, not that Voice now uses it (#10474)", async ({ page, request }) => {
  // Two Models on one Voice account: the tile opens its picker on that account's list.
  const response = await request.post("/api/connections", {
    data: {
      name: "ElevenLabs save-fail regression",
      provider: "audio",
      audioSource: "elevenlabs",
      baseUrl: "https://api.elevenlabs.io",
      apiKey: "",
      model: "eleven_multilingual_v2",
      defaultForAgents: true,
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  const row = (await response.json()) as { id: string; accountId: string };
  const otherResponse = await request.post("/api/connections", {
    data: {
      name: "ElevenLabs save-fail other",
      provider: "audio",
      audioSource: "elevenlabs",
      baseUrl: "https://api.elevenlabs.io",
      apiKey: "",
      model: "eleven_v3",
      accountId: row.accountId,
    },
  });
  expect(otherResponse.ok(), await otherResponse.text()).toBeTruthy();
  const other = (await otherResponse.json()) as { id: string };
  try {
    await seedUIState(page, {
      hasCompletedOnboarding: true,
      sidebarOpen: false,
      rightPanelOpen: true,
      rightPanel: "connections",
      connectionsCollapsed: [],
    });
    await page.addInitScript((value) => localStorage.setItem("marinara:whats-new:seen-version", value), version);
    await page.route("**/api/connections/*/models*", (route) =>
      route.fulfill({
        json: {
          models: [
            { id: "eleven_multilingual_v2", name: "Eleven Multilingual v2" },
            { id: "eleven_v3", name: "Eleven v3" },
          ],
        },
      }),
    );
    // The Voice job is a flag on the audio Model; its save is the PATCH that fails.
    await page.route("**/api/connections/*", async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      return route.fulfill({ status: 500, json: { error: "boom" } });
    });
    await page.goto("/");
    const jobs = await openJobsPage(page);
    await jobs.locator('[data-defaults-role="voice"] [data-defaults-tile]').click();
    const picker = page.getByRole("dialog", { name: "Model for Voice", exact: true });
    await picker.locator(`[data-switcher-entry="${other.id}"]`).filter({ visible: true }).click();
    await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Could not save." })).toBeVisible();
    // Counted once: an absence check that retries would only wait for an 8-second toast to expire.
    expect(
      await page
        .locator("[data-sonner-toast]")
        .filter({ hasText: /Voice now uses/ })
        .count(),
    ).toBe(0);
    if (await picker.isVisible()) await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    const listed = await request.get("/api/connections");
    const rows = (await listed.json()) as Array<{ id: string; defaultForAgents?: unknown }>;
    const voiceFlag = (id: string) => {
      const flag = rows.find((item) => item.id === id)?.defaultForAgents;
      return flag === true || flag === "true";
    };
    expect(voiceFlag(row.id)).toBe(true);
    expect(voiceFlag(other.id)).toBe(false);
  } finally {
    await request.delete(`/api/connections/${other.id}`);
    await request.delete(`/api/connections/${row.id}`);
    await request.delete(`/api/connection-accounts/${row.accountId}`);
  }
});

test("Retrying a Voice settings save cancels the older failed save refresh", async ({ page, request }) => {
  const original = await (await request.get("/api/tts/config")).json();
  const before = { ...original, autoplayConvo: false, autoplayGame: false };
  let saved = before;
  let attempts = 0;
  let reapplied = false;
  let staleReadStarted = false;
  let releaseRead = () => {};
  let releaseSave = () => {};
  const staleRead = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const nextSave = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route("**/api/tts/config", async (route) => {
    if (route.request().method() === "GET") {
      if (attempts === 1 && !staleReadStarted) {
        staleReadStarted = true;
        await staleRead;
        // The retry cancels this request before the old result leaves the fixture.
        return route.fulfill({ json: before }).catch(() => {});
      }
      return route.fulfill({ json: saved });
    }
    attempts++;
    if (attempts === 1) return route.fulfill({ status: 500, json: { error: "first save failed" } });
    await nextSave;
    saved = route.request().postDataJSON();
    reapplied = true;
    return route.fulfill({ json: {} });
  });
  await seedUIState(page, {
    hasCompletedOnboarding: true,
    sidebarOpen: false,
    rightPanelOpen: true,
    rightPanel: "connections",
  });
  await page.addInitScript((value) => localStorage.setItem("marinara:whats-new:seen-version", value), version);
  await page.goto("/");
  try {
    await openJobSettings(page, "voice");
    const voice = page.getByRole("dialog", { name: "Voice settings", exact: true });
    const conversation = voice.getByRole("checkbox", { name: "Conversation messages", exact: true });
    const game = voice.getByRole("checkbox", { name: "Game narration", exact: true });
    // The playback card saves on a short delay; the first save fails and its refresh read is held.
    await conversation.check();
    const failed = page.locator("[data-sonner-toast]").filter({ hasText: "Failed to save TTS settings." });
    await expect(failed).toBeVisible();
    await expect.poll(() => staleReadStarted).toBe(true);
    const canceled = page.waitForEvent("requestfailed", {
      predicate: (incoming) => incoming.method() === "GET" && new URL(incoming.url()).pathname === "/api/tts/config",
    });
    await game.check();
    await canceled;
    await expect.poll(() => attempts).toBe(2);
    releaseRead();
    releaseSave();
    await expect.poll(() => reapplied).toBe(true);
    expect([saved.autoplayConvo, saved.autoplayGame]).toEqual([true, true]);
    await expect(conversation).toBeChecked();
    await expect(game).toBeChecked();
  } finally {
    releaseRead();
    releaseSave();
  }
});
