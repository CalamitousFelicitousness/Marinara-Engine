import type { EffectiveGenerationParameters } from "../../hooks/use-effective-generation-parameters";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  GENERATION_PARAMETER_SEND_KEYS,
  isClaudeOpus55Model,
  customRequestHeadersSchema,
  normalizeThinkingTagPairs,
  reasoningEffortChoices,
  relevantGenerationParameters,
  verbosityChoices,
  type ChatParameterOverride,
  type ChatParameterOverrides,
  type ChatPostProcessing,
  type GenerationParameterBaseline,
  type GenerationParameterChoice,
  type GenerationParameterKey,
  type GenerationParameterSendKey,
  type GenerationParameterSendMap,
  type GenerationParameters,
  type ModelParameterCapabilities,
  type ManagedGenerationParameterDefinition,
  type ParameterTraceLayer,
  type ThinkingTagPair,
} from "@marinara-engine/shared";
import { cn } from "../../lib/utils";
import { ParameterSourceControl, type ParameterSource } from "./ParameterSourceControl";
import { SettingsSwitch } from "../panels/settings/SettingControls";
import { MacroTextarea, type MacroTextareaProps } from "./MacroTextarea";
import { HelpTooltip } from "./HelpTooltip";
import { Select } from "./Select";
import { parseGenerationParameterDraft } from "../../lib/generation-parameter-draft";
import { parseCustomParametersDraft } from "../../lib/generation-custom-parameters";
import { generationLevelLabel } from "../../lib/generation-level-label";
import { useTranslation as useUiTranslation } from "react-i18next";
import { useCustomGenerationParameters } from "../../hooks/use-custom-generation-parameters";

export type EditableGenerationParameters = Pick<
  GenerationParameters,
  | "temperature"
  | "maxTokens"
  | "topP"
  | "topK"
  | "minP"
  | "frequencyPenalty"
  | "presencePenalty"
  | "reasoningEffort"
  | "verbosity"
  | "serviceTier"
  | "strictRoleFormatting"
  | "singleUserMessage"
  | "assistantPrefill"
  | "assistantReasoningPrefill"
  | "customThinkingTags"
  | "customParameters"
  | "customHeaders"
  | "managedCustomParameters"
  | "enabledParameters"
>;

type EditableGenerationParameterOverrides = Partial<EditableGenerationParameters>;

const SERVICE_TIERS = [null, "flex", "priority"] as const;
const THINKING_TAG_CONTENT_PLACEHOLDER = "{{thinking}}";
const PARAM_CHOICE_ACTIVE_CLASS = "bg-[var(--primary)]/15 text-[var(--primary)] ring-1 ring-[var(--primary)]/30";
const PARAM_CHOICE_IDLE_CLASS =
  "bg-[var(--secondary)] text-[var(--muted-foreground)] ring-1 ring-[var(--border)] hover:bg-[var(--accent)]";
const PARAM_TEXTAREA_CLASS =
  "mari-chrome-field mt-1 w-full !rounded-md px-3 py-2 pr-8 text-xs leading-relaxed [text-indent:0] placeholder:[text-indent:0]";

const LEGACY_PARAMETER_SEND_DEFAULTS: GenerationParameterSendMap = Object.fromEntries(
  GENERATION_PARAMETER_SEND_KEYS.map((key) => [key, true]),
) as GenerationParameterSendMap;

export const STRICT_CONNECTION_PARAMETER_SEND_DEFAULTS: GenerationParameterSendMap = {
  temperature: false,
  maxTokens: true,
  topP: false,
  topK: false,
  frequencyPenalty: false,
  presencePenalty: false,
  reasoningEffort: true,
  verbosity: false,
};

export const CHAT_PARAMETER_DEFAULTS: EditableGenerationParameters = {
  temperature: 1,
  maxTokens: 4096,
  topP: 1,
  topK: 0,
  minP: 0,
  frequencyPenalty: 0,
  presencePenalty: 0,
  reasoningEffort: "maximum",
  verbosity: "high",
  serviceTier: null,
  strictRoleFormatting: true,
  singleUserMessage: false,
  assistantPrefill: "",
  assistantReasoningPrefill: "",
  customThinkingTags: [],
  customParameters: {},
  managedCustomParameters: {},
  enabledParameters: LEGACY_PARAMETER_SEND_DEFAULTS,
};

export const ROLEPLAY_PARAMETER_DEFAULTS: EditableGenerationParameters = {
  temperature: 1,
  maxTokens: 8192,
  topP: 1,
  topK: 0,
  minP: 0,
  frequencyPenalty: 0,
  presencePenalty: 0,
  reasoningEffort: "maximum",
  verbosity: "high",
  serviceTier: null,
  strictRoleFormatting: true,
  singleUserMessage: false,
  assistantPrefill: "",
  assistantReasoningPrefill: "",
  customThinkingTags: [],
  customParameters: {},
  managedCustomParameters: {},
  enabledParameters: LEGACY_PARAMETER_SEND_DEFAULTS,
};

export const CONNECTION_PARAMETER_DEFAULTS: EditableGenerationParameters = {
  ...ROLEPLAY_PARAMETER_DEFAULTS,
  enabledParameters: STRICT_CONNECTION_PARAMETER_SEND_DEFAULTS,
};

function normalizeEnabledParameters(source: unknown): GenerationParameterSendMap | undefined {
  if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
  const record = source as Record<string, unknown>;
  const result: GenerationParameterSendMap = {};
  for (const key of GENERATION_PARAMETER_SEND_KEYS) {
    if (typeof record[key] === "boolean") result[key] = record[key] as boolean;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function mergeEnabledParameters(
  defaults: GenerationParameterSendMap | undefined,
  overrides: GenerationParameterSendMap | undefined,
): GenerationParameterSendMap | undefined {
  if (!defaults && !overrides) return undefined;
  return { ...(defaults ?? {}), ...(overrides ?? {}) };
}

export function parseEditableGenerationParameters(raw: unknown): EditableGenerationParameterOverrides | null {
  let parsed = raw;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }

  if (!parsed || typeof parsed !== "object") return null;

  const source = parsed as Record<string, unknown>;
  const next: EditableGenerationParameterOverrides = {};

  if (typeof source.temperature === "number") next.temperature = source.temperature;
  if (typeof source.maxTokens === "number") next.maxTokens = source.maxTokens;
  if (typeof source.topP === "number") next.topP = source.topP;
  if (typeof source.topK === "number") next.topK = source.topK;
  if (typeof source.minP === "number") next.minP = source.minP;
  if (typeof source.frequencyPenalty === "number") next.frequencyPenalty = source.frequencyPenalty;
  if (typeof source.presencePenalty === "number") next.presencePenalty = source.presencePenalty;
  if (
    source.reasoningEffort === null ||
    source.reasoningEffort === "low" ||
    source.reasoningEffort === "medium" ||
    source.reasoningEffort === "high" ||
    source.reasoningEffort === "xhigh" ||
    source.reasoningEffort === "maximum"
  ) {
    next.reasoningEffort = source.reasoningEffort;
  }
  if (
    source.verbosity === null ||
    source.verbosity === "low" ||
    source.verbosity === "medium" ||
    source.verbosity === "high"
  ) {
    next.verbosity = source.verbosity;
  }
  if (source.serviceTier === null || source.serviceTier === "flex" || source.serviceTier === "priority") {
    next.serviceTier = source.serviceTier;
  }
  if (typeof source.strictRoleFormatting === "boolean") next.strictRoleFormatting = source.strictRoleFormatting;
  if (typeof source.singleUserMessage === "boolean") next.singleUserMessage = source.singleUserMessage;
  if (source.customHeaders !== undefined) {
    const headers = customRequestHeadersSchema.safeParse(source.customHeaders);
    if (headers.success) next.customHeaders = headers.data;
  }
  if (typeof source.assistantPrefill === "string") {
    next.assistantPrefill = source.assistantPrefill;
  }
  if (typeof source.assistantReasoningPrefill === "string") {
    next.assistantReasoningPrefill = source.assistantReasoningPrefill;
  }
  if (Array.isArray(source.customThinkingTags)) {
    next.customThinkingTags = normalizeThinkingTagPairs(source.customThinkingTags);
  }
  if (
    source.customParameters &&
    typeof source.customParameters === "object" &&
    !Array.isArray(source.customParameters) &&
    Object.keys(source.customParameters).length > 0
  ) {
    next.customParameters = source.customParameters as Record<string, unknown>;
  }
  if (
    source.managedCustomParameters &&
    typeof source.managedCustomParameters === "object" &&
    !Array.isArray(source.managedCustomParameters)
  ) {
    const managedValues = Object.fromEntries(
      Object.entries(source.managedCustomParameters as Record<string, unknown>).flatMap(([id, candidate]) => {
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return [];
        const record = candidate as Record<string, unknown>;
        if (typeof record.enabled !== "boolean" || typeof record.value !== "number" || !Number.isFinite(record.value)) {
          return [];
        }
        return [[id, { enabled: record.enabled, value: record.value }]];
      }),
    );
    if (Object.keys(managedValues).length > 0) next.managedCustomParameters = managedValues;
  }
  const enabledParameters = normalizeEnabledParameters(source.enabledParameters);
  if (enabledParameters) next.enabledParameters = enabledParameters;

  return Object.keys(next).length > 0 ? next : null;
}

/**
 * Only the settings these fields edit, picked from a full parameter set. A preset's stored parameters hold more
 * (Squash system messages, stop sequences, an imported Min P…), and the fields must never write defaults over them.
 */
export function pickEditableGenerationParameters(source: GenerationParameters): EditableGenerationParameters {
  const picked: Record<string, unknown> = {};
  for (const key of [...Object.keys(CHAT_PARAMETER_DEFAULTS), "customHeaders"]) {
    const value = (source as unknown as Record<string, unknown>)[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked as EditableGenerationParameters;
}

export function getEditableGenerationParameters(
  defaults: EditableGenerationParameters,
  overrides: unknown,
  provider?: string | null,
): EditableGenerationParameters {
  const parsed = parseEditableGenerationParameters(overrides) ?? {};
  return {
    ...defaults,
    // Codex keeps its own thinking level until one is picked, so its parameters start at Default.
    ...(provider === "openai_chatgpt" ? { reasoningEffort: null } : {}),
    ...parsed,
    // The request merges custom parameter values per parameter, so a chat's own map adds to the connection's.
    managedCustomParameters: { ...defaults.managedCustomParameters, ...parsed.managedCustomParameters },
    enabledParameters: mergeEnabledParameters(defaults.enabledParameters, parsed.enabledParameters),
  };
}

/**
 * The custom parameter values a chat keeps as its own: those it already had and those that now differ from what it
 * inherits. The rest are left out, so they keep following the connection.
 */
export function managedParameterOverrides(
  own: EditableGenerationParameters["managedCustomParameters"] | undefined,
  inherited: EditableGenerationParameters["managedCustomParameters"],
  next: EditableGenerationParameters["managedCustomParameters"],
): EditableGenerationParameters["managedCustomParameters"] {
  return Object.fromEntries(
    Object.entries(next).filter(
      ([id, entry]) => own?.[id] !== undefined || JSON.stringify(entry) !== JSON.stringify(inherited[id]),
    ),
  );
}

export function GenerationParametersFields({
  value,
  onChange,
  showServiceTier = false,
  showOpenRouterServiceTier = showServiceTier,
  showCustomHeaders = false,
  showTokenLimits = true,
  effectiveParameters,
  provider,
  model,
  baseUrl,
  modelCapabilities,
  enabledParametersFallback = LEGACY_PARAMETER_SEND_DEFAULTS,
}: {
  value: EditableGenerationParameters;
  onChange: (next: EditableGenerationParameters) => void;
  showServiceTier?: boolean;
  showCustomHeaders?: boolean;
  showTokenLimits?: boolean;
  effectiveParameters?: EffectiveGenerationParameters;
  /** Used only when no provider is given. */
  showOpenRouterServiceTier?: boolean;
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
  modelCapabilities?: ModelParameterCapabilities | null;
  enabledParametersFallback?: GenerationParameterSendMap;
}) {
  const { t: localizeUi } = useUiTranslation();
  const effectiveHint = (key: string, displayValue?: string) => {
    const entry = effectiveParameters?.[key];
    if (!entry) return undefined;
    const value =
      displayValue ??
      (!entry.enabled
        ? localizeUi("generationParameters.effective.notSent")
        : entry.value === null
          ? localizeUi("generationParameters.effective.providerDefault")
          : typeof entry.value === "object"
            ? JSON.stringify(entry.value)
            : String(entry.value));
    return localizeUi("generationParameters.effective.value", {
      value,
      source: localizeUi(`generationParameters.source.${entry.source}`),
    });
  };
  const levelLabel = (level: string) => generationLevelLabel(level, localizeUi);
  // Levels read "Low", "High"; the saved and sent values stay as they are.
  const effectiveLevelHint = (key: "reasoningEffort" | "verbosity") => {
    const entry = effectiveParameters?.[key];
    return effectiveHint(key, entry?.enabled && typeof entry.value === "string" ? levelLabel(entry.value) : undefined);
  };
  const choiceTitle = (choice: GenerationParameterChoice<unknown>) =>
    choice.providerDefault
      ? localizeUi("generationParameters.providerDefaultLevel", { level: levelLabel(choice.providerDefault) })
      : choice.description;
  const effectiveLine = (key: string, displayValue?: string) =>
    effectiveParameters?.[key] ? (
      <p className="mt-1 break-words text-[0.625rem] text-[var(--muted-foreground)]" data-effective-parameter={key}>
        {effectiveHint(key, displayValue)}
      </p>
    ) : null;
  const { data: managedDefinitions = [] } = useCustomGenerationParameters();
  const context = {
    provider,
    model,
    baseUrl,
    capabilities: modelCapabilities ?? null,
    reasoningEffort: value.reasoningEffort,
  };
  const relevant = provider === undefined ? null : relevantGenerationParameters(context);
  const show = (key: GenerationParameterKey) =>
    (showTokenLimits || key !== "maxTokens") &&
    (relevant ? relevant.has(key) : key !== "serviceTier" || showOpenRouterServiceTier);
  // One Min P control (#9816). With no Model picked the request can go to any connection, and every one that takes
  // custom parameters sends a custom min_p, so it stands in for the built-in field, which only two kinds of connection
  // send. Elsewhere the built-in field, where it shows, takes the custom one's place. Only the exact key overrides it.
  const customMinP = managedDefinitions.find((definition) => definition.requestKey === "min_p");
  const showMinP = show("minP") && !(customMinP && relevant && !provider);
  const managedControls = showMinP
    ? managedDefinitions.filter((definition) => definition !== customMinP)
    : managedDefinitions;
  // Custom parameters are merged over the built-in field, so while a Model's custom min_p is on, the field edits it
  // and it stays on. A preset's custom values are never sent, so its field always edits its own Min P.
  const sentCustomMinP =
    showMinP && customMinP && provider && value.managedCustomParameters[customMinP.id]?.enabled ? customMinP : null;
  const effortChoices = reasoningEffortChoices({ ...context, selected: value.reasoningEffort }).filter(
    (choice) => choice.value !== null || !isClaudeOpus55Model(model ?? ""),
  );
  const verbosityOptions = verbosityChoices(context);
  const set = <K extends keyof EditableGenerationParameters>(key: K, nextValue: EditableGenerationParameters[K]) => {
    onChange({ ...value, [key]: nextValue });
  };
  const setSend = (key: GenerationParameterSendKey, enabled: boolean) => {
    onChange({
      ...value,
      enabledParameters: { ...enabledParametersFallback, ...(value.enabledParameters ?? {}), [key]: enabled },
    });
  };
  const isSendEnabled = (key: GenerationParameterSendKey) =>
    (value.enabledParameters ?? enabledParametersFallback)[key] !== false;
  const showSamplingGrid = show("temperature") || show("maxTokens") || show("topP") || show("topK") || showMinP;
  const showPenaltyGrid = show("frequencyPenalty") || show("presencePenalty");
  const setManagedParameter = (
    definition: ManagedGenerationParameterDefinition,
    patch: Partial<{ enabled: boolean; value: number }>,
  ) => {
    const current = value.managedCustomParameters[definition.id] ?? {
      enabled: false,
      value: definition.min,
    };
    set("managedCustomParameters", {
      ...value.managedCustomParameters,
      [definition.id]: { ...current, ...patch },
    });
  };

  return (
    <div className="space-y-3">
      {showSamplingGrid && (
        <div className="grid grid-cols-2 gap-2">
          {show("temperature") && (
            <ParamInput
              label={localizeUi("ui.ui.generationparametersfields.temperature")}
              help={localizeUi(
                "ui.ui.generationparametersfields.controlsRandomnessLowerValuesMakeOutputMoreFocusedAnd",
              )}
              value={value.temperature}
              onChange={(nextValue) => set("temperature", nextValue)}
              effective={effectiveHint("temperature")}
              sendEnabled={isSendEnabled("temperature")}
              onSendChange={(enabled) => setSend("temperature", enabled)}
              min={0}
              max={2}
              step={0.05}
            />
          )}
          {show("maxTokens") && (
            <ParamInput
              label={localizeUi("ui.agents.agenteditor.maxOutputTokens")}
              help={localizeUi("ui.ui.generationparametersfields.theMaximumNumberOfTokensTheModelCanGenerate")}
              value={value.maxTokens}
              onChange={(nextValue) => set("maxTokens", nextValue)}
              effective={effectiveHint("maxTokens")}
              sendEnabled={isSendEnabled("maxTokens")}
              onSendChange={(enabled) => setSend("maxTokens", enabled)}
              min={1}
              step={256}
            />
          )}
          {show("topP") && (
            <ParamInput
              label={localizeUi("ui.ui.generationparametersfields.topP")}
              help={localizeUi(
                "ui.ui.generationparametersfields.nucleusSamplingOnlyConsidersTokensWhoseCumulativeProbabilityReaches",
              )}
              value={value.topP}
              onChange={(nextValue) => set("topP", nextValue)}
              effective={effectiveHint("topP")}
              sendEnabled={isSendEnabled("topP")}
              onSendChange={(enabled) => setSend("topP", enabled)}
              min={0}
              max={1}
              step={0.05}
            />
          )}
          {show("topK") && (
            <ParamInput
              label={localizeUi("ui.ui.generationparametersfields.topK")}
              help={localizeUi("ui.ui.generationparametersfields.limitsTheModelToOnlyConsiderTheTopK")}
              value={value.topK}
              onChange={(nextValue) => set("topK", nextValue)}
              effective={effectiveHint("topK")}
              sendEnabled={isSendEnabled("topK")}
              onSendChange={(enabled) => setSend("topK", enabled)}
              min={0}
              max={500}
              step={1}
            />
          )}
          {/* 0 sends nothing. */}
          {showMinP && (
            <ParamInput
              label={localizeUi("ui.ui.generationparametersfields.minP")}
              help={localizeUi("ui.ui.generationparametersfields.minPHelp")}
              value={
                sentCustomMinP
                  ? (value.managedCustomParameters[sentCustomMinP.id]?.value ?? sentCustomMinP.min)
                  : (value.minP ?? 0)
              }
              onChange={(nextValue) =>
                sentCustomMinP ? setManagedParameter(sentCustomMinP, { value: nextValue }) : set("minP", nextValue)
              }
              effective={effectiveHint("minP")}
              // The custom parameter's own switch; turned off, the field edits the built-in Min P.
              sendEnabled={sentCustomMinP ? true : undefined}
              onSendChange={sentCustomMinP ? (enabled) => setManagedParameter(sentCustomMinP, { enabled }) : undefined}
              min={sentCustomMinP?.min ?? 0}
              max={sentCustomMinP?.max ?? 1}
              step={0.01}
            />
          )}
        </div>
      )}
      {showPenaltyGrid && (
        <div className="grid grid-cols-2 gap-2">
          {show("frequencyPenalty") && (
            <ParamInput
              label={localizeUi("ui.ui.generationparametersfields.frequency")}
              help={localizeUi("ui.ui.generationparametersfields.penalizesTokensBasedOnHowOftenTheyVeAlready")}
              value={value.frequencyPenalty}
              onChange={(nextValue) => set("frequencyPenalty", nextValue)}
              effective={effectiveHint("frequencyPenalty")}
              sendEnabled={isSendEnabled("frequencyPenalty")}
              onSendChange={(enabled) => setSend("frequencyPenalty", enabled)}
              min={-2}
              max={2}
              step={0.05}
            />
          )}
          {show("presencePenalty") && (
            <ParamInput
              label={localizeUi("ui.ui.generationparametersfields.presence")}
              help={localizeUi("ui.ui.generationparametersfields.penalizesTokensThatHaveAppearedAtAllRegardlessOf")}
              value={value.presencePenalty}
              onChange={(nextValue) => set("presencePenalty", nextValue)}
              effective={effectiveHint("presencePenalty")}
              sendEnabled={isSendEnabled("presencePenalty")}
              onSendChange={(enabled) => setSend("presencePenalty", enabled)}
              min={-2}
              max={2}
              step={0.05}
            />
          )}
        </div>
      )}
      {show("customParameters") && managedControls.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {managedControls.map((definition) => {
            const stored = value.managedCustomParameters[definition.id];
            return (
              <ParamInput
                key={definition.id}
                label={definition.name}
                help={definition.tooltip}
                value={stored?.value ?? definition.min}
                onChange={(nextValue) => setManagedParameter(definition, { value: nextValue })}
                sendEnabled={stored?.enabled === true}
                onSendChange={(enabled) => setManagedParameter(definition, { enabled })}
                min={definition.min}
                max={definition.max}
                step={Math.max(0.001, Math.min(1, (definition.max - definition.min) / 100))}
              />
            );
          })}
        </div>
      )}
      <div className="space-y-2">
        <div className="text-[0.625rem] font-medium text-[var(--muted-foreground)]">
          <span className="inline-flex items-center gap-1">
            {localizeUi("settings.generation.postProcessing.label")}
            <HelpTooltip text={localizeUi("settings.generation.postProcessing.help")} size="0.625rem" />
          </span>
          <Select
            label={localizeUi("settings.generation.postProcessing.label")}
            className="mari-chrome-field mt-1 w-full rounded-md px-3 py-2 text-xs"
            value={value.singleUserMessage ? "single" : value.strictRoleFormatting ? "apply" : "none"}
            onChange={(next) =>
              onChange({
                ...value,
                strictRoleFormatting: next === "apply",
                singleUserMessage: next === "single",
              })
            }
            options={[
              { value: "apply", label: localizeUi("settings.generation.postProcessing.apply") },
              { value: "none", label: localizeUi("settings.generation.postProcessing.none") },
              { value: "single", label: localizeUi("settings.generation.postProcessing.single") },
            ]}
          />
          {effectiveLine(
            effectiveParameters?.singleUserMessage?.value ? "singleUserMessage" : "strictRoleFormatting",
            localizeUi(
              effectiveParameters?.singleUserMessage?.value
                ? "settings.generation.postProcessing.single"
                : effectiveParameters?.strictRoleFormatting?.value
                  ? "settings.generation.postProcessing.apply"
                  : "settings.generation.postProcessing.none",
            ),
          )}
        </div>
        {show("assistantPrefill") && (
          <div>
            <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
              {localizeUi("ui.ui.generationparametersfields.assistantPrefill")}
              <HelpTooltip
                text={localizeUi("ui.ui.generationparametersfields.optionalAssistantRoleTextAppendedAfterTheFinalUser")}
                size="0.625rem"
              />
            </span>
            <DraftMacroTextarea
              value={value.assistantPrefill ?? ""}
              onCommit={(nextValue) => set("assistantPrefill", nextValue)}
              rows={3}
              title={localizeUi("ui.ui.generationparametersfields.assistantPrefill")}
              className={PARAM_TEXTAREA_CLASS}
              placeholder={localizeUi("ui.ui.generationparametersfields.thinking", {
                value1: "<",
                value2: ">",
              }).trimStart()}
            />
            {effectiveLine("assistantPrefill")}
          </div>
        )}
        {show("assistantReasoningPrefill") && (
          <div>
            <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
              {localizeUi("ui.ui.generationparametersfields.assistantReasoningPrefill")}
              <HelpTooltip
                text={localizeUi("ui.ui.generationparametersfields.optionalReasoningContentOnTheFinalAssistantMessage")}
                size="0.625rem"
              />
            </span>
            <DraftMacroTextarea
              value={value.assistantReasoningPrefill ?? ""}
              onCommit={(nextValue) => set("assistantReasoningPrefill", nextValue)}
              rows={3}
              title={localizeUi("ui.ui.generationparametersfields.assistantReasoningPrefill")}
              className={PARAM_TEXTAREA_CLASS}
              placeholder={localizeUi("generationParameters.assistantReasoningPrefill.placeholder")}
            />
            {effectiveLine("assistantReasoningPrefill")}
          </div>
        )}
        {show("customThinkingTags") && (
          <ThinkingTagsInput
            value={value.customThinkingTags}
            onChange={(nextValue) => set("customThinkingTags", nextValue)}
          />
        )}
        {show("customThinkingTags") && effectiveLine("customThinkingTags")}
        {show("customParameters") && (
          <CustomParametersInput
            value={value.customParameters}
            onChange={(nextValue) => set("customParameters", nextValue)}
          />
        )}
        {show("customParameters") && effectiveLine("customParameters")}
        {showCustomHeaders && (
          <CustomParametersInput
            headers
            value={value.customHeaders ?? {}}
            onChange={(nextValue) => set("customHeaders", nextValue as Record<string, string>)}
          />
        )}
        {show("serviceTier") && (
          <div>
            <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
              {localizeUi("settings.generation.serviceTier.label")}
              <HelpTooltip text={localizeUi("settings.generation.serviceTier.help")} size="0.625rem" />
            </span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {SERVICE_TIERS.map((tier) => (
                <button
                  key={tier ?? "default"}
                  type="button"
                  onClick={() => set("serviceTier", tier)}
                  aria-pressed={value.serviceTier === tier}
                  className={cn(
                    "rounded-md px-2 py-1 text-[0.625rem] font-medium transition-all",
                    value.serviceTier === tier ? PARAM_CHOICE_ACTIVE_CLASS : PARAM_CHOICE_IDLE_CLASS,
                  )}
                >
                  {tier ? tier.charAt(0).toUpperCase() + tier.slice(1) : localizeUi("ui.noodle.noodlehome.default")}
                </button>
              ))}
            </div>
            {effectiveLine("serviceTier")}
          </div>
        )}
        {show("reasoningEffort") && (
          <div>
            <ParameterHeader
              label={localizeUi("ui.ui.generationparametersfields.reasoningEffort")}
              help={localizeUi(
                provider === "openai_chatgpt"
                  ? "generationParameters.reasoningEffort.codexHelp"
                  : "ui.ui.generationparametersfields.howMuchReasoningWorkTheProviderShouldSpendBefore",
              )}
              effective={effectiveLevelHint("reasoningEffort")}
              sendEnabled={isSendEnabled("reasoningEffort")}
              onSendChange={(enabled) => setSend("reasoningEffort", enabled)}
            />
            <div className="mt-1 flex flex-wrap gap-1.5">
              {effortChoices.map((choice) => (
                <button
                  key={choice.value ?? "none"}
                  type="button"
                  title={choiceTitle(choice)}
                  onClick={() => set("reasoningEffort", choice.value)}
                  aria-pressed={value.reasoningEffort === choice.value}
                  className={cn(
                    "rounded-md px-2 py-1 text-[0.625rem] font-medium transition-all",
                    value.reasoningEffort === choice.value ? PARAM_CHOICE_ACTIVE_CLASS : PARAM_CHOICE_IDLE_CLASS,
                  )}
                >
                  {choice.label !== null
                    ? levelLabel(choice.label)
                    : choice.kind === "default"
                      ? localizeUi("ui.noodle.noodlehome.default")
                      : localizeUi("ui.ui.generationparametersfields.reasoningOff")}
                </button>
              ))}
            </div>
          </div>
        )}
        {show("verbosity") && (
          <div>
            <ParameterHeader
              label={localizeUi("ui.ui.generationparametersfields.verbosity")}
              help={localizeUi("ui.ui.generationparametersfields.controlsHowLongAndDetailedResponsesShouldBeLow")}
              effective={effectiveLevelHint("verbosity")}
              sendEnabled={isSendEnabled("verbosity")}
              onSendChange={(enabled) => setSend("verbosity", enabled)}
            />
            <div className="mt-1 flex flex-wrap gap-1.5">
              {verbosityOptions.map((choice) => (
                <button
                  key={choice.value ?? "none"}
                  type="button"
                  title={choiceTitle(choice)}
                  onClick={() => set("verbosity", choice.value)}
                  aria-pressed={value.verbosity === choice.value}
                  className={cn(
                    "rounded-md px-2 py-1 text-[0.625rem] font-medium transition-all",
                    value.verbosity === choice.value ? PARAM_CHOICE_ACTIVE_CLASS : PARAM_CHOICE_IDLE_CLASS,
                  )}
                >
                  {choice.label !== null ? levelLabel(choice.label) : localizeUi("ui.game.gamesurfacecomponent.none")}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export interface ChatParameterSources {
  overrides: ChatParameterOverrides;
  baseline: GenerationParameterBaseline | undefined;
  baselineLoading: boolean;
  onOverridesChange: (next: ChatParameterOverrides) => void;
}

const BASELINE_SOURCE_KEYS: Record<ParameterTraceLayer, string> = {
  default: "ui.ui.generationparametersfields.baselineAppDefault",
  preset: "ui.ui.generationparametersfields.baselineFromPreset",
  connection: "ui.ui.generationparametersfields.baselineFromConnection",
  chat: "ui.ui.generationparametersfields.baselineFromConnection",
  scene: "ui.ui.generationparametersfields.baselineScene",
  "game mode": "ui.ui.generationparametersfields.baselineGameMode",
  "model rule": "ui.ui.generationparametersfields.baselineModelRule",
  "agent rule": "ui.ui.generationparametersfields.baselineFromConnection",
  "agent settings": "ui.ui.generationparametersfields.baselineFromConnection",
};

type ChatNumberKey = "temperature" | "maxTokens" | "topP" | "topK" | "frequencyPenalty" | "presencePenalty";

/** What a locked field shows; a note is placeholder text, never a value. */
type LockedDisplay = { text: string; struck: boolean; note: boolean };

/** Where a layer below the chat would send `text`, `null` when nothing would be sent, `undefined` when unknown. */
type BelowChat = { text: string; source: ParameterTraceLayer } | null | undefined;

function sourceOf(override: { mode: "override" | "off" } | undefined): ParameterSource {
  return override?.mode ?? "connection";
}

function LockedParameterField({
  label,
  display,
  multiline = false,
}: {
  label: string;
  display: LockedDisplay;
  multiline?: boolean;
}) {
  const className = cn(
    multiline
      ? PARAM_TEXTAREA_CLASS
      : "mari-chrome-field mari-chrome-field--compact mt-0.5 w-full !rounded-md px-2.5 py-1.5 text-xs",
    display.note && "italic",
    display.struck && "line-through",
  );
  const text = display.note ? { value: "", placeholder: display.text } : { value: display.text };
  return multiline ? (
    <textarea disabled aria-label={label} title={display.text} rows={3} className={className} {...text} />
  ) : (
    <input type="text" disabled aria-label={label} title={display.text} className={className} {...text} />
  );
}

function FieldLabel({ label, help }: { label: string; help?: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
      {label}
      {help && <HelpTooltip text={help} size="0.625rem" />}
    </span>
  );
}

/**
 * A chat's Advanced Parameters: each field follows the layers below the chat (Connection), sets its own value
 * (Override), or sends nothing (Off). Locked fields show the value those layers would send and where it comes from.
 * Settings the connection's request builder never sends are not offered.
 */
export function ChatGenerationParametersFields({
  value,
  onChange,
  sources,
  provider,
  model,
  baseUrl,
  modelCapabilities,
}: {
  /** Start values for fields switched to Override, and the chat's own Custom Parameters. */
  value: EditableGenerationParameters;
  onChange: (next: EditableGenerationParameters) => void;
  sources: ChatParameterSources;
  /** Undefined when no single connection applies; every setting is then offered. */
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
  modelCapabilities?: ModelParameterCapabilities | null;
}) {
  const { t: localizeUi } = useUiTranslation();
  const { data: managedDefinitions = [] } = useCustomGenerationParameters();
  const { overrides, baseline, baselineLoading, onOverridesChange } = sources;
  const effortOverride = overrides.reasoningEffort;
  const context = {
    provider,
    model,
    baseUrl,
    capabilities: modelCapabilities ?? null,
    // Which settings matter can depend on the effort this chat would send.
    reasoningEffort:
      effortOverride?.mode === "override"
        ? effortOverride.value
        : (baseline?.parameters?.reasoningEffort.value ?? value.reasoningEffort),
  };
  const relevant = provider === undefined ? null : relevantGenerationParameters(context);
  const show = (key: GenerationParameterKey) => (relevant ? relevant.has(key) : key !== "serviceTier");
  const effortChoices = reasoningEffortChoices({ ...context, selected: context.reasoningEffort }).filter(
    (choice) => choice.value !== null || !isClaudeOpus55Model(model ?? ""),
  );
  const verbosityOptions = verbosityChoices(context);

  const setOverride = (key: keyof ChatParameterOverrides, next: unknown) => {
    const updated = { ...overrides } as Record<string, unknown>;
    if (next === undefined) delete updated[key];
    else updated[key] = next;
    onOverridesChange(updated as ChatParameterOverrides);
  };
  const setManaged = (id: string, next: ChatParameterOverride<number> | undefined) => {
    const managed = { ...overrides.managed };
    if (next === undefined) delete managed[id];
    else managed[id] = next;
    setOverride("managed", Object.keys(managed).length > 0 ? managed : undefined);
  };

  const unavailableNote = () =>
    localizeUi(
      baselineLoading
        ? "ui.ui.generationparametersfields.baselineLoading"
        : baseline?.connection.kind === "random"
          ? "ui.ui.generationparametersfields.baselineRandomPool"
          : "ui.ui.generationparametersfields.baselineNoConnection",
    );
  const note = (text: string): LockedDisplay => ({ text, struck: false, note: true });
  const notSentByConnection = localizeUi("ui.ui.generationparametersfields.baselineNotSentByConnection");
  // Off strikes through only a value that would really be sent; with nothing to withhold it says so instead.
  const lockedDisplay = (source: ParameterSource, below: BelowChat, notSentText: string): LockedDisplay => {
    if (below === undefined) return note(unavailableNote());
    if (source === "off") {
      return below
        ? { text: below.text, struck: true, note: false }
        : note(localizeUi("ui.ui.generationparametersfields.baselineNotSentInChat"));
    }
    return below
      ? { text: localizeUi(BASELINE_SOURCE_KEYS[below.source], { value: below.text }), struck: false, note: false }
      : note(notSentText);
  };
  const sendKeyBelow = (key: GenerationParameterSendKey): BelowChat => {
    const entry = baseline?.parameters?.[key];
    if (!entry) return undefined;
    return entry.sent && entry.value !== null ? { text: String(entry.value), source: entry.source } : null;
  };
  const sendKeyNotSent = (key: GenerationParameterSendKey) => {
    const notSentBy = baseline?.parameters?.[key]?.notSentBy;
    return notSentBy === "suppressed" || notSentBy === "model rule"
      ? localizeUi("ui.ui.generationparametersfields.baselineNotSentForModel")
      : notSentByConnection;
  };

  const numberRows: Array<{
    key: ChatNumberKey;
    label: string;
    help: string;
    min: number;
    max?: number;
    step: number;
  }> = [
    {
      key: "temperature",
      label: localizeUi("ui.ui.generationparametersfields.temperature"),
      help: localizeUi("ui.ui.generationparametersfields.controlsRandomnessLowerValuesMakeOutputMoreFocusedAnd"),
      min: 0,
      max: 2,
      step: 0.05,
    },
    {
      key: "maxTokens",
      label: localizeUi("ui.agents.agenteditor.maxOutputTokens"),
      help: localizeUi("ui.ui.generationparametersfields.theMaximumNumberOfTokensTheModelCanGenerate"),
      min: 1,
      step: 256,
    },
    {
      key: "topP",
      label: localizeUi("ui.ui.generationparametersfields.topP"),
      help: localizeUi(
        "ui.ui.generationparametersfields.nucleusSamplingOnlyConsidersTokensWhoseCumulativeProbabilityReaches",
      ),
      min: 0,
      max: 1,
      step: 0.05,
    },
    {
      key: "topK",
      label: localizeUi("ui.ui.generationparametersfields.topK"),
      help: localizeUi("ui.ui.generationparametersfields.limitsTheModelToOnlyConsiderTheTopK"),
      min: 0,
      max: 500,
      step: 1,
    },
    {
      key: "frequencyPenalty",
      label: localizeUi("ui.ui.generationparametersfields.frequency"),
      help: localizeUi("ui.ui.generationparametersfields.penalizesTokensBasedOnHowOftenTheyVeAlready"),
      min: -2,
      max: 2,
      step: 0.05,
    },
    {
      key: "presencePenalty",
      label: localizeUi("ui.ui.generationparametersfields.presence"),
      help: localizeUi("ui.ui.generationparametersfields.penalizesTokensThatHaveAppearedAtAllRegardlessOf"),
      min: -2,
      max: 2,
      step: 0.05,
    },
  ];

  const renderChoiceRow = <K extends "reasoningEffort" | "verbosity">(
    key: K,
    label: string,
    help: string,
    choices: ReadonlyArray<GenerationParameterChoice<EditableGenerationParameters[K]>>,
    nullLabel: (choice: GenerationParameterChoice<EditableGenerationParameters[K]>) => string,
  ) => {
    const override = overrides[key] as ChatParameterOverride<EditableGenerationParameters[K]> | undefined;
    const source = sourceOf(override);
    const entry = baseline?.parameters?.[key];
    const selected = override?.mode === "override" ? override.value : entry?.sent ? entry.value : undefined;
    const locked = override?.mode !== "override";
    return (
      <div>
        <ParameterHeader label={label} help={help} />
        <ParameterSourceControl
          label={label}
          value={source}
          onChange={(next) =>
            setOverride(
              key,
              next === "connection"
                ? undefined
                : next === "off"
                  ? { mode: "off" }
                  : { mode: "override", value: entry ? entry.value : value[key] },
            )
          }
        />
        <div className={cn("mt-1 flex flex-wrap gap-1.5", locked && "opacity-50")}>
          {choices.map((choice) => {
            const pressed = selected !== undefined && selected === choice.value;
            return (
              <button
                key={choice.value ?? "none"}
                type="button"
                title={
                  choice.providerDefault
                    ? localizeUi("generationParameters.providerDefaultLevel", {
                        level: generationLevelLabel(choice.providerDefault, localizeUi),
                      })
                    : choice.description
                }
                disabled={locked}
                onClick={() => setOverride(key, { mode: "override", value: choice.value })}
                aria-pressed={pressed}
                className={cn(
                  "rounded-md px-2 py-1 text-[0.625rem] font-medium transition-all disabled:cursor-not-allowed",
                  pressed ? PARAM_CHOICE_ACTIVE_CLASS : PARAM_CHOICE_IDLE_CLASS,
                  pressed && source === "off" && "line-through",
                )}
              >
                {choice.label !== null ? generationLevelLabel(choice.label, localizeUi) : nullLabel(choice)}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderPrefillRow = (
    key: "assistantPrefill" | "assistantReasoningPrefill",
    label: string,
    help: string,
    placeholder: string,
  ) => {
    const override = overrides[key];
    const source = sourceOf(override);
    const field = baseline?.fields?.[key];
    const below: BelowChat = baseline?.fields
      ? field?.value
        ? { text: field.value, source: field.source }
        : null
      : undefined;
    return (
      <div>
        <FieldLabel label={label} help={help} />
        <ParameterSourceControl
          label={label}
          value={source}
          onChange={(next) =>
            setOverride(
              key,
              next === "connection"
                ? undefined
                : next === "off"
                  ? { mode: "off" }
                  : { mode: "override", value: field?.value ?? value[key] ?? "" },
            )
          }
        />
        {override?.mode === "override" ? (
          <DraftMacroTextarea
            value={override.value}
            onCommit={(nextValue) => setOverride(key, { mode: "override", value: nextValue })}
            rows={3}
            title={label}
            className={PARAM_TEXTAREA_CLASS}
            placeholder={placeholder}
          />
        ) : (
          <LockedParameterField multiline label={label} display={lockedDisplay(source, below, notSentByConnection)} />
        )}
      </div>
    );
  };

  const postProcessingLabel = localizeUi("settings.generation.postProcessing.label");
  const postProcessingOverride = overrides.postProcessing;
  const postProcessingBelow = baseline?.fields?.postProcessing;
  const postProcessingOption = (settings: ChatPostProcessing) =>
    settings.singleUserMessage ? "single" : settings.strictRoleFormatting ? "apply" : "none";

  const tagsLabel = localizeUi("ui.ui.thinkingtagsinput.thinkingTags");
  const tagsOverride = overrides.customThinkingTags;
  const tagsSource = sourceOf(tagsOverride);
  const tagsField = baseline?.fields?.customThinkingTags;
  const tagsBelow: BelowChat = baseline?.fields
    ? tagsField && tagsField.value.length > 0
      ? { text: stringifyThinkingTags(tagsField.value), source: tagsField.source }
      : null
    : undefined;
  const tagsControl = (
    <ParameterSourceControl
      label={tagsLabel}
      value={tagsSource}
      onChange={(next) =>
        setOverride(
          "customThinkingTags",
          next === "connection"
            ? undefined
            : next === "off"
              ? { mode: "off" }
              : { mode: "override", value: tagsField?.value ?? value.customThinkingTags },
        )
      }
    />
  );

  const tierOverride = overrides.serviceTier;
  const tierField = baseline?.fields?.serviceTier;
  const selectedTier = tierOverride ? tierOverride.value : tierField ? tierField.value : undefined;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {numberRows
          .filter((row) => show(row.key))
          .map((row) => {
            const override = overrides[row.key] as ChatParameterOverride<number> | undefined;
            const source = sourceOf(override);
            const baselineValue = baseline?.parameters?.[row.key]?.value;
            return (
              <div key={row.key}>
                <ParameterHeader label={row.label} help={row.help} />
                <ParameterSourceControl
                  label={row.label}
                  value={source}
                  onChange={(next) =>
                    setOverride(
                      row.key,
                      next === "connection"
                        ? undefined
                        : next === "off"
                          ? { mode: "off" }
                          : {
                              mode: "override",
                              value: typeof baselineValue === "number" ? baselineValue : value[row.key],
                            },
                    )
                  }
                />
                {override?.mode === "override" ? (
                  <ParamNumberField
                    label={row.label}
                    value={override.value}
                    onChange={(nextValue) => setOverride(row.key, { mode: "override", value: nextValue })}
                    min={row.min}
                    max={row.max}
                    step={row.step}
                  />
                ) : (
                  <LockedParameterField
                    label={row.label}
                    display={lockedDisplay(source, sendKeyBelow(row.key), sendKeyNotSent(row.key))}
                  />
                )}
              </div>
            );
          })}
      </div>
      {show("customParameters") && managedDefinitions.length > 0 && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {managedDefinitions.map((definition) => {
            const override = overrides.managed?.[definition.id];
            const source = sourceOf(override);
            const entry = baseline?.managed?.[definition.id];
            const below: BelowChat = baseline?.managed
              ? entry?.enabled
                ? { text: String(entry.value), source: entry.source }
                : null
              : undefined;
            return (
              <div key={definition.id}>
                <ParameterHeader label={definition.name} help={definition.tooltip} />
                <ParameterSourceControl
                  label={definition.name}
                  value={source}
                  onChange={(next) =>
                    setManaged(
                      definition.id,
                      next === "connection"
                        ? undefined
                        : next === "off"
                          ? { mode: "off" }
                          : { mode: "override", value: entry?.value ?? definition.min },
                    )
                  }
                />
                {override?.mode === "override" ? (
                  <ParamNumberField
                    label={definition.name}
                    value={override.value}
                    onChange={(nextValue) => setManaged(definition.id, { mode: "override", value: nextValue })}
                    min={definition.min}
                    max={definition.max}
                    step={Math.max(0.001, Math.min(1, (definition.max - definition.min) / 100))}
                  />
                ) : (
                  <LockedParameterField
                    label={definition.name}
                    display={lockedDisplay(source, below, notSentByConnection)}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="space-y-2">
        <div>
          <FieldLabel label={postProcessingLabel} help={localizeUi("settings.generation.postProcessing.help")} />
          <ParameterSourceControl
            label={postProcessingLabel}
            value={sourceOf(postProcessingOverride)}
            allowOff={false}
            onChange={(next) =>
              setOverride(
                "postProcessing",
                next === "override"
                  ? {
                      mode: "override",
                      value: postProcessingBelow?.value ?? {
                        strictRoleFormatting: value.strictRoleFormatting,
                        singleUserMessage: value.singleUserMessage,
                      },
                    }
                  : undefined,
              )
            }
          />
          {postProcessingOverride ? (
            <Select
              label={postProcessingLabel}
              className="mari-chrome-field mt-1 w-full rounded-md px-3 py-2 text-xs"
              value={postProcessingOption(postProcessingOverride.value)}
              onChange={(next) =>
                setOverride("postProcessing", {
                  mode: "override",
                  value: { strictRoleFormatting: next === "apply", singleUserMessage: next === "single" },
                })
              }
              options={[
                { value: "apply", label: localizeUi("settings.generation.postProcessing.apply") },
                { value: "none", label: localizeUi("settings.generation.postProcessing.none") },
                { value: "single", label: localizeUi("settings.generation.postProcessing.single") },
              ]}
            />
          ) : (
            <Select
              label={postProcessingLabel}
              disabled
              className="mari-chrome-field mt-1 w-full rounded-md px-3 py-2 text-xs"
              value="locked"
              onChange={() => {}}
              options={[
                {
                  value: "locked",
                  label: postProcessingBelow
                    ? localizeUi(BASELINE_SOURCE_KEYS[postProcessingBelow.source], {
                        value: localizeUi(
                          `settings.generation.postProcessing.${postProcessingOption(postProcessingBelow.value)}`,
                        ),
                      })
                    : unavailableNote(),
                },
              ]}
            />
          )}
        </div>
        {show("assistantPrefill") &&
          renderPrefillRow(
            "assistantPrefill",
            localizeUi("ui.ui.generationparametersfields.assistantPrefill"),
            localizeUi("ui.ui.generationparametersfields.optionalAssistantRoleTextAppendedAfterTheFinalUser"),
            localizeUi("ui.ui.generationparametersfields.thinking", { value1: "<", value2: ">" }).trimStart(),
          )}
        {show("assistantReasoningPrefill") &&
          renderPrefillRow(
            "assistantReasoningPrefill",
            localizeUi("ui.ui.generationparametersfields.assistantReasoningPrefill"),
            localizeUi("ui.ui.generationparametersfields.optionalReasoningContentOnTheFinalAssistantMessage"),
            localizeUi("generationParameters.assistantReasoningPrefill.placeholder"),
          )}
        {!show("customThinkingTags") ? null : tagsOverride?.mode === "override" ? (
          <ThinkingTagsInput
            value={tagsOverride.value}
            onChange={(nextValue) => setOverride("customThinkingTags", { mode: "override", value: nextValue })}
            sourceControl={tagsControl}
          />
        ) : (
          <div>
            <FieldLabel
              label={tagsLabel}
              help={localizeUi("ui.ui.thinkingtagsinput.thinkingMarksTheHiddenReasoningSlotAndWillBe")}
            />
            {tagsControl}
            <LockedParameterField
              multiline
              label={tagsLabel}
              display={lockedDisplay(tagsSource, tagsBelow, notSentByConnection)}
            />
          </div>
        )}
        {show("customParameters") &&
          baseline?.customParameters &&
          Object.keys(baseline.customParameters).length > 0 && (
            <div>
              <FieldLabel label={localizeUi("ui.ui.generationparametersfields.connectionCustomParameters")} />
              <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-[var(--secondary)] px-2.5 py-1.5 text-[0.625rem] text-[var(--muted-foreground)]">
                {stringifyCustomParameters(baseline.customParameters)}
              </pre>
            </div>
          )}
        {show("customParameters") && (
          <CustomParametersInput
            value={value.customParameters}
            onChange={(nextValue) => onChange({ ...value, customParameters: nextValue })}
          />
        )}
        {show("serviceTier") && (
          <div>
            <FieldLabel
              label={localizeUi("settings.generation.serviceTier.label")}
              help={localizeUi("settings.generation.serviceTier.help")}
            />
            <ParameterSourceControl
              label={localizeUi("settings.generation.serviceTier.label")}
              value={sourceOf(tierOverride)}
              allowOff={false}
              onChange={(next) =>
                setOverride(
                  "serviceTier",
                  next === "override" ? { mode: "override", value: tierField?.value ?? value.serviceTier } : undefined,
                )
              }
            />
            <div className={cn("mt-1 flex flex-wrap gap-1.5", !tierOverride && "opacity-50")}>
              {SERVICE_TIERS.map((tier) => (
                <button
                  key={tier ?? "default"}
                  type="button"
                  disabled={!tierOverride}
                  onClick={() => setOverride("serviceTier", { mode: "override", value: tier })}
                  aria-pressed={selectedTier === tier}
                  className={cn(
                    "rounded-md px-2 py-1 text-[0.625rem] font-medium transition-all disabled:cursor-not-allowed",
                    selectedTier === tier ? PARAM_CHOICE_ACTIVE_CLASS : PARAM_CHOICE_IDLE_CLASS,
                  )}
                >
                  {tier ? tier.charAt(0).toUpperCase() + tier.slice(1) : localizeUi("ui.noodle.noodlehome.default")}
                </button>
              ))}
            </div>
          </div>
        )}
        {show("reasoningEffort") &&
          renderChoiceRow(
            "reasoningEffort",
            localizeUi("ui.ui.generationparametersfields.reasoningEffort"),
            localizeUi("ui.ui.generationparametersfields.howMuchReasoningWorkTheProviderShouldSpendBefore"),
            effortChoices,
            (choice) =>
              choice.kind === "default"
                ? localizeUi("ui.noodle.noodlehome.default")
                : localizeUi("ui.ui.generationparametersfields.reasoningOff"),
          )}
        {show("verbosity") &&
          renderChoiceRow(
            "verbosity",
            localizeUi("ui.ui.generationparametersfields.verbosity"),
            localizeUi("ui.ui.generationparametersfields.controlsHowLongAndDetailedResponsesShouldBeLow"),
            verbosityOptions,
            () => localizeUi("ui.game.gamesurfacecomponent.none"),
          )}
      </div>
    </div>
  );
}

function DraftMacroTextarea({
  value,
  onCommit,
  onFocus,
  onBlur,
  onExpandedClose,
  ...props
}: Omit<MacroTextareaProps, "value" | "onChange"> & {
  value: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  const draftRef = useRef(draft);
  const valueRef = useRef(value);
  const onCommitRef = useRef(onCommit);
  draftRef.current = draft;
  valueRef.current = value;
  onCommitRef.current = onCommit;

  useEffect(() => {
    if (!focused) setDraft(value);
  }, [focused, value]);

  const commit = () => {
    if (draftRef.current !== valueRef.current) onCommitRef.current(draftRef.current);
  };

  useEffect(
    () => () => {
      if (draftRef.current !== valueRef.current) onCommitRef.current(draftRef.current);
    },
    [],
  );

  return (
    <MacroTextarea
      {...props}
      value={draft}
      onChange={setDraft}
      onFocus={() => {
        setFocused(true);
        onFocus?.();
      }}
      onBlur={() => {
        commit();
        setFocused(false);
        onBlur?.();
      }}
      onExpandedClose={() => {
        commit();
        onExpandedClose?.();
      }}
    />
  );
}

function ThinkingTagsInput({
  value,
  onChange,
  sourceControl,
}: {
  value: ThinkingTagPair[];
  onChange: (next: ThinkingTagPair[]) => void;
  /** Rendered between the label and the field in a chat's Advanced Parameters. */
  sourceControl?: ReactNode;
}) {
  const { t: localizeUi } = useUiTranslation();
  const serialized = stringifyThinkingTags(value);
  const [draft, setDraft] = useState(serialized);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(serialized);
      setError(null);
    }
  }, [focused, serialized]);

  const commit = () => {
    const parsed = parseThinkingTagsDraft(draft);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    onChange(parsed.value);
    setDraft(stringifyThinkingTags(parsed.value));
  };

  return (
    <div>
      <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
        {localizeUi("ui.ui.thinkingtagsinput.thinkingTags")}
        <HelpTooltip
          text={localizeUi("ui.ui.thinkingtagsinput.thinkingMarksTheHiddenReasoningSlotAndWillBe")}
          size="0.625rem"
        />
      </span>
      {sourceControl}
      <MacroTextarea
        value={draft}
        onFocus={() => setFocused(true)}
        onChange={(nextValue) => {
          setDraft(nextValue);
          setError(null);
        }}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onExpandedClose={commit}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
        rows={2}
        spellCheck={false}
        title={localizeUi("ui.ui.thinkingtagsinput.thinkingTags")}
        ariaLabel={localizeUi("ui.ui.thinkingtagsinput.thinkingTags")}
        className={PARAM_TEXTAREA_CLASS}
        placeholder={
          focused
            ? ""
            : localizeUi("ui.ui.thinkingtagsinput.thinkingValue1Thinking", { value1: THINKING_TAG_CONTENT_PLACEHOLDER })
        }
      />
      {error ? (
        <p className="mt-1 text-[0.5625rem] text-amber-500">{error}</p>
      ) : (
        <p className="mt-1 text-[0.5625rem] text-[var(--muted-foreground)]/70">
          {localizeUi("ui.ui.thinkingtagsinput.oneWrapperPerLine")} {THINKING_TAG_CONTENT_PLACEHOLDER}{" "}
          {localizeUi("ui.ui.thinkingtagsinput.willBeReplacedByAnyContentBetweenTheSpecified")}
        </p>
      )}
    </div>
  );
}

function stringifyThinkingTags(value: ThinkingTagPair[] | null | undefined): string {
  const normalized = normalizeThinkingTagPairs(value);
  return normalized.map((pair) => `${pair.open}${THINKING_TAG_CONTENT_PLACEHOLDER}${pair.close}`).join("\n");
}

function parseThinkingTagsDraft(draft: string): { ok: true; value: ThinkingTagPair[] } | { ok: false; error: string } {
  const lines = draft
    .split(/\r?\n/g)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { ok: true, value: [] };

  const pairs: ThinkingTagPair[] = [];
  for (const line of lines) {
    const separatorIndex = line.indexOf(THINKING_TAG_CONTENT_PLACEHOLDER);
    if (separatorIndex < 0) {
      return { ok: false, error: `Use ${THINKING_TAG_CONTENT_PLACEHOLDER} between opening and closing tags.` };
    }
    if (line.indexOf(THINKING_TAG_CONTENT_PLACEHOLDER, separatorIndex + THINKING_TAG_CONTENT_PLACEHOLDER.length) >= 0) {
      return { ok: false, error: `Use ${THINKING_TAG_CONTENT_PLACEHOLDER} only once per line.` };
    }
    const open = line.slice(0, separatorIndex).trim();
    const close = line.slice(separatorIndex + THINKING_TAG_CONTENT_PLACEHOLDER.length).trim();
    if (!open || !close) {
      return {
        ok: false,
        error: `Both opening and closing tags are required around ${THINKING_TAG_CONTENT_PLACEHOLDER}.`,
      };
    }
    pairs.push({ open, close });
  }

  return { ok: true, value: normalizeThinkingTagPairs(pairs) };
}

export function CustomParametersInput({
  value,
  onChange,
  headers = false,
  help,
  placeholder,
}: {
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  headers?: boolean;
  help?: string;
  placeholder?: string;
}) {
  const { t: localizeUi } = useUiTranslation();
  const serialized = stringifyCustomParameters(value);
  const [draft, setDraft] = useState(serialized);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const label = localizeUi(
    headers ? "settings.connection.customHeaders.label" : "ui.ui.customparametersinput.customParameters",
  );

  useEffect(() => {
    if (!focused && error === null) {
      setDraft(serialized);
    }
  }, [error, focused, serialized]);

  const commit = () => {
    const parsed = parseCustomParametersDraft(draft);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    if (headers && !customRequestHeadersSchema.safeParse(parsed.value).success) {
      setError(localizeUi("settings.connection.customHeaders.invalid"));
      return;
    }
    setError(null);
    onChange(parsed.value);
    setDraft(stringifyCustomParameters(parsed.value));
  };

  return (
    <div>
      <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
        {label}
        <HelpTooltip
          text={
            help ??
            localizeUi(
              headers
                ? "settings.connection.customHeaders.help"
                : "ui.ui.customparametersinput.optionalRawJsonObjectMergedIntoTheProviderRequest",
            )
          }
          size="0.625rem"
        />
      </span>
      <MacroTextarea
        value={draft}
        onFocus={() => setFocused(true)}
        onChange={(nextValue) => {
          setDraft(nextValue);
          setError(null);
        }}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onExpandedClose={commit}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
        rows={3}
        spellCheck={false}
        ariaInvalid={Boolean(error)}
        title={label}
        ariaLabel={label}
        className={PARAM_TEXTAREA_CLASS}
        placeholder={
          focused
            ? ""
            : (placeholder ??
              localizeUi(
                headers
                  ? "settings.connection.customHeaders.example"
                  : "ui.ui.customparametersinput.reasoningEffortHigh",
              ))
        }
      />
      {error ? (
        <p className="mt-1 text-[0.5625rem] text-amber-500">{error}</p>
      ) : (
        <p className="mt-1 text-[0.5625rem] text-[var(--muted-foreground)]/70">
          {help ??
            localizeUi(
              headers
                ? "settings.connection.customHeaders.help"
                : "ui.ui.customparametersinput.acceptsStringsNumbersBooleansNullArraysAndNestedObjects",
            )}
        </p>
      )}
    </div>
  );
}

function stringifyCustomParameters(value: Record<string, unknown> | null | undefined): string {
  if (!value || Object.keys(value).length === 0) return "";
  return JSON.stringify(value, null, 2);
}

function ParamInput({
  label,
  value,
  onChange,
  sendEnabled,
  onSendChange,
  min,
  max,
  step,
  help,
  effective,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  /** Left out for a setting with no send switch (Min P: 0 sends nothing). */
  sendEnabled?: boolean;
  onSendChange?: (enabled: boolean) => void;
  min: number;
  max?: number;
  step: number;
  help?: string;
  effective?: string;
}) {
  return (
    <div>
      <ParameterHeader
        label={label}
        help={help}
        effective={effective}
        sendEnabled={sendEnabled}
        onSendChange={onSendChange}
      />
      <ParamNumberField label={label} value={value} onChange={onChange} min={min} max={max} step={step} />
    </div>
  );
}

function ParamNumberField({
  label,
  value,
  onChange,
  min,
  max,
  step,
}: {
  label: string;
  value: number;
  onChange: (next: number) => void;
  min: number;
  max?: number;
  step: number;
}) {
  const [draft, setDraft] = useState(String(value));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(String(value));
    setError(null);
  }, [value]);

  const commit = () => {
    const nextValue = parseGenerationParameterDraft(draft);
    if (nextValue !== null && nextValue >= min && (max === undefined || nextValue <= max)) {
      onChange(nextValue);
      setDraft(String(nextValue));
      setError(null);
      return;
    }
    setError(
      max === undefined
        ? `Enter a value of ${min.toLocaleString()} or higher.`
        : `Enter a value from ${min.toLocaleString()} to ${max.toLocaleString()}.`,
    );
    setDraft(String(value));
  };

  return (
    <>
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.currentTarget.blur();
          }
        }}
        min={min}
        {...(max === undefined ? {} : { max })}
        step={step}
        className="mari-chrome-field mari-chrome-field--compact mt-0.5 w-full !rounded-md px-2.5 py-1.5 text-xs"
      />
      {error && <p className="mt-1 text-[0.5625rem] text-amber-500">{error}</p>}
    </>
  );
}

function ParameterHeader({
  label,
  help,
  effective,
  sendEnabled,
  onSendChange,
}: {
  label: string;
  help?: string;
  effective?: string;
  /** Omitted where a ParameterSourceControl decides whether the parameter is sent. */
  sendEnabled?: boolean;
  onSendChange?: (enabled: boolean) => void;
}) {
  const { t: localizeUi } = useUiTranslation();
  return (
    <>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1 text-[0.625rem] font-medium text-[var(--muted-foreground)]">
          <span className="truncate">{label}</span>
          {help && <HelpTooltip text={help} size="0.625rem" />}
        </span>
        {onSendChange ? (
          <SettingsSwitch
            ariaLabel={`Send ${label} parameter`}
            checked={sendEnabled !== false}
            onChange={onSendChange}
            labelPosition="start"
            className="!gap-0 !rounded-md !p-0 hover:!bg-transparent"
            title={
              sendEnabled
                ? localizeUi("ui.ui.parameterheader.thisParameterIsSentToTheModel")
                : localizeUi("ui.ui.parameterheader.thisParameterIsNotSentToTheModel")
            }
          />
        ) : null}
      </div>
      {effective && (
        // One line like the label: wrapping would push this column's input below its neighbour's.
        <p
          className="mt-1 truncate text-[0.625rem] text-[var(--muted-foreground)]"
          title={effective}
          data-effective-parameter={label}
        >
          {effective}
        </p>
      )}
    </>
  );
}
