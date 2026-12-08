import {
  DEFAULT_GENERATION_PARAMS,
  GENERATION_PARAMETER_SEND_KEYS,
  CUSTOM_GENERATION_PARAMETERS_SETTINGS_KEY,
  parseManagedGenerationParameterDefinitions,
  type ParameterTraceLayer,
  withoutPresetTokenLimits,
  isStockMarinaraUniversalPreset,
} from "@marinara-engine/shared";
import type { DB } from "../../db/connection.js";
import { createConnectionsStorage } from "../storage/connections.storage.js";
import type { ConnectionRow } from "../storage/connection-accounts.storage.js";
import { createChatsStorage } from "../storage/chats.storage.js";
import { createPromptsStorage } from "../storage/prompts.storage.js";
import { createAppSettingsStorage } from "../storage/app-settings.storage.js";
import { getPresetGenerationParameters } from "../prompt/assembler.js";
import {
  defaultGenerationParameterValues,
  presetGenerationParameterValues,
  resolveGenerationParameterRuntime,
  usesPresetAssembly,
} from "./provider-generation-runtime.js";
import { keepsCodexDefaultEffort, storedParameterSources } from "./generation-parameters.js";
import { resolveModelAccessPolicy } from "./model-access-policy.js";
import { sentOutputBudget } from "./empty-response-reason.js";
import { applyChatModelOverride, readChatModelOverride } from "./connection-resolution.js";
import { buildGenerationPromptPresetCandidates } from "../../routes/generate/prompt-preset-selection.js";
import { parseExtra, parseStoredGenerationParameters } from "../../routes/generate/generate-route-utils.js";

type PromptPresetLookup = Pick<ReturnType<typeof createPromptsStorage>, "getById">;

type StoredParameters = ReturnType<typeof parseStoredGenerationParameters>;

/** Client label keys (`generationParameters.source.*`) for each trace layer. */
const SOURCE_LABELS: Record<ParameterTraceLayer, string> = {
  default: "defaults",
  preset: "preset",
  connection: "connection",
  chat: "chat",
  scene: "scene",
  "game mode": "game",
  "model rule": "provider",
  "agent rule": "provider",
  "agent settings": "provider",
};

/** The first saved preset among generation's candidates, and which candidate it was (`request`, `connection` or `chat`). */
export async function findGenerationPromptPreset(
  presets: PromptPresetLookup,
  args: Parameters<typeof buildGenerationPromptPresetCandidates>[0],
) {
  for (const candidate of buildGenerationPromptPresetCandidates(args)) {
    const preset = await presets.getById(candidate.id);
    if (preset) return { preset, source: candidate.source };
  }
  return null;
}

/**
 * Read saved settings using the same layer resolver as generation, without assembling a prompt or calling a model.
 * `POST /generate/parameters` (the Effective line) returns `preview`; Mari's `chat.effective` also names `preset`, and
 * passes `resolved`, the connection the chat replies with (its own model pick applied), in place of the saved row.
 * Without `resolved`, the chat's own model pick is applied to its connection here, as generation does (#10223).
 */
export async function previewGenerationParameters(
  db: DB,
  input: { connectionId: string; chatId?: string },
  resolved?: ConnectionRow,
) {
  const saved = resolved ?? (await createConnectionsStorage(db).getById(input.connectionId));
  if (!saved) return { notFound: "Connection not found" } as const;
  const chat = input.chatId ? await createChatsStorage(db).getById(input.chatId) : null;
  if (input.chatId && !chat) return { notFound: "Chat not found" } as const;
  // The pick runs with neutral tuning: no saved default parameters, preset or Max output tokens override.
  const connection = chat ? applyChatModelOverride(saved, readChatModelOverride(chat)) : saved;
  const metadata = (parseExtra(chat?.metadata) ?? {}) as Record<string, unknown>;
  const chatMode = chat?.mode ?? "roleplay";
  const found = await findGenerationPromptPreset(createPromptsStorage(db), {
    chatMode,
    chatPromptPresetId: chat?.promptPresetId,
    connectionPromptPresetId: connection.promptPresetId,
  });
  const preset = found?.preset ?? null;
  // Conversation and Game chats read their preset for prompt text only, as generation does.
  const presetApplies = !!preset && !isStockMarinaraUniversalPreset(preset) && usesPresetAssembly(chatMode);
  const presetParams = preset ? getPresetGenerationParameters(preset) : { ...DEFAULT_GENERATION_PARAMS };
  const storedPresetParams: StoredParameters = presetApplies
    ? withoutPresetTokenLimits(parseStoredGenerationParameters(preset?.parameters) ?? {})
    : null;
  const policy = resolveModelAccessPolicy(connection);
  const definitions = parseManagedGenerationParameterDefinitions(
    await createAppSettingsStorage(db).get(CUSTOM_GENERATION_PARAMETERS_SETTINGS_KEY),
  );
  const runtime = resolveGenerationParameterRuntime({
    connection,
    chatMode,
    isSceneChat: metadata.sceneStatus === "active",
    chatParameters: metadata.chatParameters,
    chatParameterOverrides: metadata.chatParameterOverrides,
    gameSetupParameters: (metadata.gameSetupConfig as Record<string, unknown> | undefined)?.generationParameters,
    managedParameterDefinitions: definitions,
    modelAccessPolicy: policy,
    initialSources: presetApplies ? storedParameterSources(storedPresetParams, "preset") : undefined,
    initial: {
      ...(presetApplies ? presetGenerationParameterValues(presetParams) : defaultGenerationParameterValues()),
      effectiveMaxContext: policy.effectiveMaxContext,
    },
  });
  const cappedOutput = sentOutputBudget(runtime.maxTokens, connection.maxTokensOverride);
  const values: Record<string, unknown> = {
    ...Object.fromEntries(
      [
        ...GENERATION_PARAMETER_SEND_KEYS,
        "serviceTier",
        "assistantPrefill",
        "assistantReasoningPrefill",
        "customThinkingTags",
        "customParameters",
      ].map((key) => [key, runtime[key as keyof typeof runtime]]),
    ),
    maxTokens: cappedOutput,
    reasoningEffort: runtime.providerReasoningEffort,
  };

  // Fields outside the sampling trace take the highest stored layer that sets them.
  const fieldLayers: Array<[StoredParameters, ParameterTraceLayer]> = [
    [runtime.chatOverrideParams, "chat"],
    [runtime.chatParams, "chat"],
    [runtime.gameSetupParams, "game mode"],
    [runtime.connectionParams, "connection"],
    [storedPresetParams, "preset"],
  ];
  const postProcessing = {
    strictRoleFormatting: DEFAULT_GENERATION_PARAMS.strictRoleFormatting,
    singleUserMessage: DEFAULT_GENERATION_PARAMS.singleUserMessage,
  };
  for (const [params] of [...fieldLayers].reverse()) {
    if (typeof params?.strictRoleFormatting === "boolean") {
      postProcessing.strictRoleFormatting = params.strictRoleFormatting;
    }
    if (typeof params?.singleUserMessage === "boolean") postProcessing.singleUserMessage = params.singleUserMessage;
  }
  values.strictRoleFormatting = postProcessing.strictRoleFormatting;
  values.singleUserMessage = postProcessing.singleUserMessage;
  const fieldSource = (key: string): string => {
    const layer = fieldLayers.find(([params]) => params && (params as Record<string, unknown>)[key] !== undefined)?.[1];
    return SOURCE_LABELS[layer ?? "default"];
  };
  const sourceOf = (key: string): string => {
    if (key === "maxTokens" && cappedOutput !== runtime.maxTokens) return "outputCap";
    const layer = runtime.parameterSources[key as keyof typeof runtime.parameterSources];
    return layer ? SOURCE_LABELS[layer] : fieldSource(key);
  };

  const keys = [
    ...GENERATION_PARAMETER_SEND_KEYS,
    "serviceTier",
    "strictRoleFormatting",
    "singleUserMessage",
    "assistantPrefill",
    "assistantReasoningPrefill",
    "customThinkingTags",
    "customParameters",
  ];
  const preview = {
    chatName: chat?.name ?? null,
    inheritedParameters: {
      maxTokens: 4096,
      ...presetParams,
      ...runtime.connectionParams,
      ...(keepsCodexDefaultEffort(connection.provider, runtime.connectionParams) ? { reasoningEffort: null } : {}),
      enabledParameters: {
        ...Object.fromEntries(GENERATION_PARAMETER_SEND_KEYS.map((key) => [key, true])),
        ...presetParams.enabledParameters,
        ...runtime.connectionParams?.enabledParameters,
      },
    },
    parameters: Object.fromEntries(
      keys.map((key) => {
        const sendKey = key as (typeof GENERATION_PARAMETER_SEND_KEYS)[number];
        const isSendKey = GENERATION_PARAMETER_SEND_KEYS.includes(sendKey);
        const disabled = runtime.enabledParameters?.[sendKey] === false;
        const suppressed = policy.suppressModelParameters && isSendKey;
        const switchLayer = isSendKey ? runtime.sendSwitchSources[sendKey] : undefined;
        return [
          key,
          {
            value: values[key] ?? null,
            source: suppressed ? "provider" : disabled ? SOURCE_LABELS[switchLayer ?? "default"] : sourceOf(key),
            enabled: !disabled && !suppressed && (values[key] !== undefined || key === "reasoningEffort"),
          },
        ];
      }),
    ),
  };
  return { preset: found, preview };
}
