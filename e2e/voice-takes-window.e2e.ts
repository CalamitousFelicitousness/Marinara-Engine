import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { seedUIState } from "./ui-state-fixture.js";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

test("Voice script & takes closes the voice controls it opened from", async ({ page, request }, testInfo) => {
  let chatId: string | null = null;
  let characterId: string | null = null;
  try {
    const character = await (
      await request.post("/api/characters", { data: { data: { name: "Takes Window Speaker" } } })
    ).json();
    characterId = character.id;
    const chat = await (
      await request.post("/api/chats", {
        data: { name: "Voice takes window", mode: "roleplay", characterIds: [character.id] },
      })
    ).json();
    chatId = chat.id;
    const message = await (
      await request.post(`/api/chats/${chat.id}/messages`, {
        data: {
          role: "assistant",
          characterId: character.id,
          content: 'She looks up. "Every line gets its own take." Then she turns back to the window.',
        },
      })
    ).json();
    const config = await (await request.get("/api/tts/config")).json();
    await page.route("**/api/tts/effective-config**", (route) =>
      route.fulfill({
        json: {
          resolvedConnectionId: null,
          resolvedConnectionName: null,
          resolvedSource: "openai",
          origin: "legacy",
          speechEnabled: true,
          config: { ...config, enabled: true, source: "openai", connectionId: "" },
        },
      }),
    );
    await page.route("**/api/app-settings/ui", (route) => route.fulfill({ json: { value: "" } }));
    await seedUIState(page, {
      hasCompletedOnboarding: true,
      sidebarOpen: false,
      rightPanelOpen: false,
      chatHelpSeenModes: ["conversation", "roleplay", "game"],
    });
    await page.addInitScript(
      ({ id, version }) => {
        localStorage.setItem("marinara-active-chat-id", id);
        localStorage.setItem("marinara:whats-new:seen-version", version);
      },
      { id: chat.id, version },
    );
    await page.goto("/");

    const row = page.locator(`[data-message-id="${message.id}"]`);
    await row.scrollIntoViewIfNeeded();
    if (testInfo.project.use.hasTouch) await row.getByText("Then she turns back to the window.").tap();
    else await row.hover();
    await row.getByRole("button", { name: /^Voice controls/u }).click();
    const menu = page.getByRole("dialog", { name: /^Voice controls/u });
    await menu.getByRole("button", { name: "Voice script & takes", exact: true }).click();

    // Popovers stack above windows: a menu left open covers the takes window's own buttons.
    await expect(page.getByText("Voice script & audio takes", { exact: true })).toBeVisible();
    await expect(menu).toHaveCount(0);
  } finally {
    if (chatId) await request.delete(`/api/chats/${chatId}?force=true`).catch(() => undefined);
    if (characterId) await request.delete(`/api/characters/${characterId}`).catch(() => undefined);
  }
});
