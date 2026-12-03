// Multiswipe: candidates 2..N of a generation request.
//
// Candidate 1 comes from the main generate path and stays the active swipe.
// Every candidate produced here is appended as a silent swipe, so the active
// index and the message row never move while the tail generates.
//
// Post-processing and parallel agents are deferred to finalize
// (POST /api/generate/multi-swipe/finalize then /api/generate/retry-agents),
// so nothing in this module executes commands, mutates world or spatial state,
// posts outward, or writes chat-level caches. Candidate text is sanitized for
// display only; unexecutable constructs are stripped and counted, never run.
// Roleplay commands that only store text are saved on the candidate's own swipe.

import {
  extractLeadingThinkingBlocks,
  isRoleplayCommandAllowed,
  MULTI_SWIPE_EXTRA_KEY,
  normalizeMultiSwipeCandidateCount,
  splitAtSceneBreaks,
  type MultiSwipePendingMarker,
  type RoleplayCommandActivity,
} from "@marinara-engine/shared";
import { logger } from "../../lib/logger.js";
import {
  parseCharacterCommands,
  parseDirectMessageCommands,
  type CharacterCommand,
} from "../../services/conversation/character-commands.js";
import { stripConversationResponseEnvelope } from "../../services/conversation/transcript-sanitize.js";
import {
  getVisibleCompletionTokens,
  stripSpacesBeforeLineBreaks,
  trimIncompleteModelEnding,
} from "../../services/generation/generation-text-utils.js";
import {
  buildParameterTrace,
  extractSentParameters,
  type ParameterTraceInput,
  type SentRequestParameters,
} from "../../services/generation/generation-parameters.js";
import {
  withLlmRequestTimeout,
  type ChatMessage,
  type ChatOptions,
  type LLMUsage,
} from "../../services/llm/base-provider.js";
import {
  parseRoleplayCommands,
  placeAfterPrefix,
  resolveRoleplayWhisperRecipient,
  roleplayCommandKey,
} from "../../services/generation/roleplay-commands.js";
import { roomRoleplayCommandAllowed } from "../../services/multiplayer/generation-policy.js";
import { extractAssistantSpatialDirective } from "../../services/spatial-context/state-resolution.js";
import { isAbortLikeError } from "./agent-result-capabilities.js";
import { sendSseEvent, type GenerationOutput } from "./sse.js";

/** SSE `multi_swipe_progress` payload. `current` is the candidate ordinal (2..total). */
export interface MultiSwipeProgressEvent {
  messageId: string;
  current: number;
  total: number;
  status: "generating" | "saved" | "failed";
}

/** SSE `swipe_appended` payload. Silent swipes never move activeSwipeIndex, so the client needs the count explicitly. */
export interface SwipeAppendedEvent {
  messageId: string;
  index: number;
  swipeCount: number;
}

/** Request shape that decides whether multiswipe applies at all. */
export interface MultiSwipeCountInput {
  requested: number | undefined;
  continueMessageId: string | null;
  impersonate: boolean;
  turnGameBots: boolean;
  chatMode: string;
  isGroupChat: boolean;
  groupChatMode: string;
}

/**
 * Candidates to generate for this request, after clamping and gating.
 *
 * A new turn fans out the same way a regenerate does: the main path saves
 * candidate 1 as a fresh assistant message whose swipe 0 the tail appends to,
 * so the caller's savedMsg/savedSwipeIndex pair is all this module ever needed.
 *
 * Returns 1 (stock behavior) for every path multiswipe does not support:
 * - continue, which extends a message in place rather than adding a swipe
 * - impersonate, which saves a user row
 * - turn-game bot turns, which drive seats rather than a chat reply
 * - game mode, whose save-time map parsing and per-swipe snapshots do not replay at finalize
 * - group individual mode, whose per-speaker name pruning is out of this module's scope
 */
export function resolveMultiSwipeCount(input: MultiSwipeCountInput): number {
  const requested = normalizeMultiSwipeCandidateCount(input.requested);
  if (requested <= 1) return 1;
  if (input.continueMessageId) return 1;
  if (input.impersonate || input.turnGameBots) return 1;
  if (input.chatMode === "game") return 1;
  if (input.isGroupChat && input.groupChatMode === "individual") return 1;
  return requested;
}

/** Decides which roleplay commands a candidate keeps, by the same rules as candidate 1. */
export interface MultiSwipeRoleplayCommandScope {
  chatMeta: Record<string, unknown>;
  characters: readonly { id: string; name: string }[];
  persona: { id: string; name: string };
  /** The one character this reply speaks for, or null when several may. */
  callerId: string | null;
  /** Notes and memories have an owner in this chat. */
  privateAvailable: boolean;
}

/** Everything the candidate sanitizer needs, resolved once by the caller. */
export interface MultiSwipeSanitizeContext {
  chatMode: "roleplay" | "conversation";
  /** Chat-configured custom thinking tag pairs, passed through to the shared extractor. */
  customThinkingTags?: unknown;
  /** Prefill text only when it was actually injected, so a doubled echo can be collapsed. */
  assistantPrefill?: string | null;
  conversationCommandsEnabled: boolean;
  /** Narrows parsed commands to the ones enabled for this chat. Absent means treat all as enabled. */
  filterEnabledCommands?: (commands: CharacterCommand[]) => CharacterCommand[];
  /** Absent drops every roleplay command. */
  roleplayCommands?: MultiSwipeRoleplayCommandScope;
  /** Roleplay chat is linked to a conversation, so <ooc> blocks are extracted rather than displayed. */
  stripOocForConnectedChat: boolean;
  conversationEnvelope: {
    speakerName: string | null;
    speakerNames: string[];
    preserveSpeakerPrefix: boolean;
  } | null;
  trimIncompleteModelOutput: boolean;
  stripSpatialDirectives: boolean;
  /** Keep only the text before the first scene break: a swipe of a split reply's earlier part. */
  firstSceneOnly?: boolean;
}

export interface MultiSwipeSanitizedCandidate {
  /** Display content. Empty means the candidate produced nothing usable. */
  content: string;
  /** Inline reasoning lifted out of the content, merged with provider-native thinking by the caller. */
  inlineThinking: string | null;
  /** Pre-strip text retained so a chosen candidate keeps commands in model-visible history. */
  conversationCommandContent: string | null;
  /** Whispers, notes, memories and documents, saved on this candidate's swipe. */
  roleplayActivity: RoleplayCommandActivity[];
  /** The reply held roleplay commands, kept or not. */
  hadRoleplayCommands: boolean;
  droppedRoleplayCommandCount: number;
  /** Conversation commands that were enabled for this chat and would have run for candidate 1. */
  droppedCommandCount: number;
  droppedDmCommandCount: number;
  droppedOocCount: number;
  droppedSpatialDirective: boolean;
}

/** True for a permitted command that only stores text. The others start work, which a candidate never does. */
function keepsRoleplayActivity(activity: RoleplayCommandActivity, scope: MultiSwipeRoleplayCommandScope): boolean {
  const { command } = activity;
  if (
    !roomRoleplayCommandAllowed(command.type) ||
    !isRoleplayCommandAllowed(scope.chatMeta, roleplayCommandKey(command), scope.callerId)
  )
    return false;
  switch (command.type) {
    case "document":
      activity.documentStyle = Math.floor(Math.random() * 3);
      return true;
    case "notes":
    case "dismiss_notes":
    case "memory":
    case "dismiss_memory":
      return scope.privateAvailable;
    case "whisper": {
      const recipient = scope.callerId
        ? resolveRoleplayWhisperRecipient(command.character, scope.characters, scope.persona)
        : null;
      if (!recipient) return false;
      activity.whisperRecipient = recipient;
      return true;
    }
    default:
      return false;
  }
}

const OOC_RE = /<ooc>([\s\S]*?)<\/ooc>/gi;

/**
 * Display-only subset of the candidate-1 post-stream pipeline in generate.routes.ts.
 *
 * Deliberately omitted, because multiswipe never reaches those paths: game speaker
 * canonicalization and group individual name pruning (both modes force count 1),
 * and thinking-only promotion (an empty candidate is simply dropped).
 *
 * The repeated-Conversation-response check is also absent, and on a new turn that
 * is a real gap rather than an unreachable path: it guards candidate 1 only, so a
 * tail candidate may repeat an earlier reply. A weak option in the spread, not
 * corrupt state, and the user can simply pick another swipe.
 */
export function sanitizeMultiSwipeCandidate(raw: string, ctx: MultiSwipeSanitizeContext): MultiSwipeSanitizedCandidate {
  let content = raw;
  let inlineThinking: string | null = null;
  let conversationCommandContent: string | null = null;
  const roleplayActivity: RoleplayCommandActivity[] = [];
  const whisperPrefixes = new Map<RoleplayCommandActivity, string>();
  let hadRoleplayCommands = false;
  let droppedRoleplayCommandCount = 0;
  let droppedCommandCount = 0;
  let droppedDmCommandCount = 0;
  let droppedOocCount = 0;
  let droppedSpatialDirective = false;

  const thinking = extractLeadingThinkingBlocks(content, ctx.customThinkingTags);
  if (thinking.stripped) {
    if (thinking.thinking) inlineThinking = thinking.thinking;
    content = thinking.content;
  }

  // Some providers echo an injected prefill twice; keep exactly one copy.
  const prefill = ctx.assistantPrefill;
  if (prefill && content.startsWith(prefill)) {
    const afterPrefill = content.slice(prefill.length);
    if (afterPrefill.startsWith(prefill)) content = prefill + afterPrefill.slice(prefill.length);
  }

  if (ctx.chatMode === "roleplay") {
    const parsed = parseRoleplayCommands(content);
    hadRoleplayCommands = parsed.content !== content;
    droppedRoleplayCommandCount = parsed.invalid;
    content = parsed.content;
    let partEnd = Infinity;
    if (ctx.firstSceneOnly) {
      const [firstPart] = splitAtSceneBreaks(content);
      if (firstPart !== undefined && firstPart !== content) {
        partEnd = content.indexOf(firstPart) + firstPart.length;
        content = firstPart;
      }
    }
    for (const activity of parsed.activity) {
      const position = parsed.positions.get(activity) ?? 0;
      if (position > partEnd) continue;
      if (!ctx.roleplayCommands || !keepsRoleplayActivity(activity, ctx.roleplayCommands)) {
        droppedRoleplayCommandCount++;
        continue;
      }
      roleplayActivity.push(activity);
      if (activity.command.type === "whisper") whisperPrefixes.set(activity, parsed.content.slice(0, position));
    }
  }

  if (ctx.conversationCommandsEnabled && ctx.chatMode === "conversation") {
    const beforeCommandParsing = content;
    const parsed = parseCharacterCommands(content);
    if (parsed.commands.length > 0) {
      const enabled = ctx.filterEnabledCommands ? ctx.filterEnabledCommands(parsed.commands) : parsed.commands;
      droppedCommandCount = enabled.length;
      if (enabled.length > 0) conversationCommandContent = beforeCommandParsing.trim();
      content = parsed.cleanContent;
    }
  }

  // DM commands are not executed for a candidate, so strip every one of them.
  if (ctx.chatMode === "roleplay") {
    const parsed = parseDirectMessageCommands(content);
    if (parsed.commands.length > 0) {
      droppedDmCommandCount = parsed.commands.length;
      content = parsed.cleanContent.replace(/\n{3,}/g, "\n\n").trim();
    }
  }

  if (ctx.stripOocForConnectedChat && ctx.chatMode === "roleplay") {
    const matches = [...content.matchAll(OOC_RE)].filter((match) => (match[1] ?? "").trim().length > 0);
    if (matches.length > 0) {
      droppedOocCount = matches.length;
      content = content
        .replace(OOC_RE, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
  }

  if (ctx.conversationEnvelope && ctx.chatMode === "conversation") {
    content = stripConversationResponseEnvelope(content, {
      speakerName: ctx.conversationEnvelope.speakerName,
      speakerNames: ctx.conversationEnvelope.speakerNames,
      preserveSpeakerPrefix: ctx.conversationEnvelope.preserveSpeakerPrefix,
    });
  }

  if (ctx.trimIncompleteModelOutput) content = trimIncompleteModelEnding(content);

  if (ctx.chatMode === "roleplay") content = stripSpacesBeforeLineBreaks(content).trim();

  if (ctx.stripSpatialDirectives) {
    const parsedSpatial = extractAssistantSpatialDirective(content);
    if (parsedSpatial.matched) {
      droppedSpatialDirective = true;
      content = parsedSpatial.cleanContent;
    }
  }

  content = content.trim();
  for (const [activity, prefix] of whisperPrefixes) {
    const offset = placeAfterPrefix(content, stripSpacesBeforeLineBreaks(prefix).trim());
    if (offset === null) continue;
    activity.contentOffset = offset;
    activity.contentAnchor = offset === 0 ? content.slice(0, 80) : content.slice(Math.max(0, offset - 80), offset);
  }

  return {
    content,
    inlineThinking,
    conversationCommandContent,
    roleplayActivity,
    hadRoleplayCommands,
    droppedRoleplayCommandCount,
    droppedCommandCount,
    droppedDmCommandCount,
    droppedOocCount,
    droppedSpatialDirective,
  };
}

/** Storage surface used by the loop. Structural so a regression can inject the real storage or a stub. */
export interface MultiSwipeChatsStorage {
  addSwipe(messageId: string, content: string, silent?: boolean): Promise<{ id: string; index: number }>;
  /** Resolves null when the target swipe row does not exist, in which case nothing was written. */
  updateMessageExtraForSwipe(messageId: string, swipeIndex: number, partial: Record<string, unknown>): Promise<unknown>;
}

/** Provider surface used by the loop. Structural so a regression can inject a fake generator. */
export interface MultiSwipeProvider {
  chat(messages: ChatMessage[], options: ChatOptions): AsyncGenerator<string, LLMUsage | void, unknown>;
}

export interface MultiSwipeCandidateRunSummary {
  /** Swipes appended by this run, in generation order. */
  appended: Array<{ index: number; contentLength: number }>;
  /** Candidate ordinals (2..total) that produced nothing usable. */
  failed: number[];
  /** True when the run stopped early because the request was aborted. */
  aborted: boolean;
}

export interface RunMultiSwipeCandidatesArgs {
  reply: GenerationOutput;
  chats: MultiSwipeChatsStorage;
  chatId: string;
  messageId: string;
  /** Candidate 1's swipe index. The marker is written here before any tail work starts. */
  activeSwipeIndex: number;
  /** Total candidates for the run, including candidate 1. */
  totalCandidates: number;
  provider: MultiSwipeProvider;
  /** The exact prompt candidate 1 was generated from. */
  providerMessages: ChatMessage[];
  /** The exact options candidate 1 was generated with. Per-candidate callbacks are overridden below. */
  chatOptions: ChatOptions;
  abortSignal: AbortSignal;
  chatGenerationTimeoutMs: number;
  debugMode: boolean;
  sanitize: MultiSwipeSanitizeContext;
  /** Request-invariant half of generationInfo. Model, provider, tokens, and timing are per candidate. */
  generationInfoStatic: Record<string, unknown>;
  /** Resolved sampling parameters shared by every candidate; the sent request is captured per candidate. */
  parameterTraceStatic?: Omit<ParameterTraceInput, "sent">;
  /** Swipe extra shared by every candidate of this run (prompt cache, injections, lorebook scan). */
  sharedSwipeExtra: Record<string, unknown>;
  pendingMarker: MultiSwipePendingMarker;
  /** Read after each candidate so a mid-run connection fallback is visible in generationInfo. */
  getProviderOrigin: () => { model: string; provider: string };
}

/**
 * Generate candidates 2..N sequentially and append each as a silent swipe.
 *
 * Sequential rather than a provider-side `n`: Anthropic, the Claude/Grok
 * subscription providers, and the local sidecar have no multi-candidate
 * parameter, and a single streamed generator cannot be demultiplexed per
 * candidate. Repeating one prompt is also the ideal prompt-cache case.
 *
 * Never throws for candidate failures: candidate 1 is already saved and active,
 * so a failed tail degrades to fewer swipes rather than a failed generation.
 */
export async function runMultiSwipeCandidates(
  args: RunMultiSwipeCandidatesArgs,
): Promise<MultiSwipeCandidateRunSummary> {
  const {
    reply,
    chats,
    chatId,
    messageId,
    activeSwipeIndex,
    totalCandidates,
    provider,
    providerMessages,
    chatOptions,
    abortSignal,
    chatGenerationTimeoutMs,
    debugMode,
    sanitize,
    generationInfoStatic,
    parameterTraceStatic,
    sharedSwipeExtra,
    pendingMarker,
    getProviderOrigin,
  } = args;

  const summary: MultiSwipeCandidateRunSummary = { appended: [], failed: [], aborted: false };

  // Written before any tail work, including when the request is already aborted:
  // agents were deferred the moment this path was taken, so the finalize trail
  // must exist even if no further candidate is produced.
  try {
    const marked = await chats.updateMessageExtraForSwipe(messageId, activeSwipeIndex, {
      [MULTI_SWIPE_EXTRA_KEY]: pendingMarker,
    });
    // A missing swipe row writes nothing, which would strand the deferred agents
    // with no way for the user to run them. Fail the tail rather than hide that.
    if (!marked) {
      logger.error(
        "[multi-swipe] Swipe %d of message %s is missing, so deferred agents cannot be recorded for chat %s",
        activeSwipeIndex,
        messageId,
        chatId,
      );
      return summary;
    }
  } catch (err) {
    logger.error(err, "[multi-swipe] Failed to mark deferred agents on chat %s message %s", chatId, messageId);
    return summary;
  }

  const originAtStart = getProviderOrigin();

  for (let candidate = 2; candidate <= totalCandidates; candidate++) {
    if (abortSignal.aborted) {
      summary.aborted = true;
      break;
    }

    sendSseEvent(reply, {
      type: "multi_swipe_progress",
      data: { messageId, current: candidate, total: totalCandidates, status: "generating" } as MultiSwipeProgressEvent,
    });

    const startedAt = Date.now();
    let raw = "";
    let providerThinking = "";
    let usage: LLMUsage | undefined;
    let finishReason: string | null = null;
    let geminiParts: unknown[] | null = null;
    let chatCompletionsReasoning: Record<string, unknown> | null = null;
    let encryptedReasoning: unknown[] | null = null;
    let sentParameters: SentRequestParameters | null = null;

    try {
      const gen = provider.chat(providerMessages, {
        ...chatOptions,
        onThinking: (chunk) => {
          providerThinking += chunk;
        },
        onResponseParts: (parts) => {
          geminiParts = parts;
        },
        onChatCompletionsReasoning: (metadata) => {
          chatCompletionsReasoning = metadata;
        },
        // Captured per candidate but never written to the chat-level reasoning
        // cache: candidate 1 stays active, so it remains authoritative there.
        // Storing the items on this swipe keeps continuity correct if the user
        // picks this candidate (generate.routes.ts reseeds the cache from extra).
        onEncryptedReasoning: (items) => {
          encryptedReasoning = items;
        },
        onRequestBody: (body, meta) => {
          sentParameters = extractSentParameters(body, meta);
        },
      });

      try {
        let result = await withLlmRequestTimeout(chatGenerationTimeoutMs, () => gen.next());
        while (!result.done) {
          if (abortSignal.aborted) break;
          raw += result.value;
          result = await withLlmRequestTimeout(chatGenerationTimeoutMs, () => gen.next());
        }
        if (result.done && result.value) {
          usage = result.value;
          finishReason = usage.finishReason ?? null;
        }
      } finally {
        // Mirrors the main loop: without forwarding a return, the admission
        // wrapper's finally never runs and the connection stays foreground-active.
        await gen.return(undefined).catch((closeError: unknown) => {
          logger.warn(closeError, "[multi-swipe] Failed to close the candidate stream");
        });
      }
    } catch (err) {
      if (abortSignal.aborted || isAbortLikeError(err)) {
        summary.aborted = true;
        break;
      }
      summary.failed.push(candidate);
      logger.warn(err, "[multi-swipe] Candidate %d/%d failed for chat %s", candidate, totalCandidates, chatId);
      sendSseEvent(reply, {
        type: "multi_swipe_progress",
        data: { messageId, current: candidate, total: totalCandidates, status: "failed" } as MultiSwipeProgressEvent,
      });
      continue;
    }

    if (abortSignal.aborted) {
      summary.aborted = true;
      break;
    }

    const durationMs = Date.now() - startedAt;
    const origin = getProviderOrigin();
    if (origin.model !== originAtStart.model || origin.provider !== originAtStart.provider) {
      logger.warn(
        "[multi-swipe] Candidate %d for chat %s came from %s/%s instead of %s/%s (connection fallback)",
        candidate,
        chatId,
        origin.provider,
        origin.model,
        originAtStart.provider,
        originAtStart.model,
      );
    }

    if (debugMode) {
      logger.debug(
        "[multi-swipe] Candidate %d/%d raw response for chat %s (%d chars):\n%s",
        candidate,
        totalCandidates,
        chatId,
        raw.length,
        raw,
      );
    }

    const sanitized = sanitizeMultiSwipeCandidate(raw, sanitize);
    // A whisper-only reply has no public text, and candidate 1 keeps those too.
    if (!sanitized.content && sanitized.roleplayActivity.length === 0) {
      summary.failed.push(candidate);
      logger.warn(
        "[multi-swipe] Candidate %d/%d produced no usable content for chat %s",
        candidate,
        totalCandidates,
        chatId,
      );
      sendSseEvent(reply, {
        type: "multi_swipe_progress",
        data: { messageId, current: candidate, total: totalCandidates, status: "failed" } as MultiSwipeProgressEvent,
      });
      continue;
    }

    if (
      sanitized.droppedRoleplayCommandCount > 0 ||
      sanitized.droppedDmCommandCount > 0 ||
      sanitized.droppedOocCount > 0 ||
      sanitized.droppedSpatialDirective ||
      sanitized.droppedCommandCount > 0
    ) {
      // Candidates never execute side effects; finalize replays agents, not commands.
      logger.warn(
        "[multi-swipe] Candidate %d for chat %s dropped %d command(s), %d DM command(s), %d OOC block(s), spatial directive: %s",
        candidate,
        chatId,
        sanitized.droppedCommandCount + sanitized.droppedRoleplayCommandCount,
        sanitized.droppedDmCommandCount,
        sanitized.droppedOocCount,
        sanitized.droppedSpatialDirective,
      );
    }

    const thinking = [providerThinking.trim(), sanitized.inlineThinking?.trim()].filter(Boolean).join("\n\n");

    let appendedIndex: number;
    try {
      const created = await chats.addSwipe(messageId, sanitized.content, true);
      appendedIndex = created.index;
      await chats.updateMessageExtraForSwipe(messageId, created.index, {
        ...sharedSwipeExtra,
        generationInfo: {
          ...generationInfoStatic,
          model: origin.model,
          provider: origin.provider,
          tokensPrompt: usage?.promptTokens ?? null,
          tokensCompletion: usage?.completionTokens ?? null,
          tokensVisibleCompletion: getVisibleCompletionTokens(usage) ?? null,
          tokensReasoning: usage?.completionReasoningTokens ?? null,
          tokensCompletionAudio: usage?.completionAudioTokens ?? null,
          tokensRejectedPrediction: usage?.rejectedPredictionTokens ?? null,
          tokensCachedPrompt: usage?.cachedPromptTokens ?? null,
          tokensCacheWritePrompt: usage?.cacheWritePromptTokens ?? null,
          durationMs,
          finishReason,
          ...(parameterTraceStatic
            ? { parameterTrace: buildParameterTrace({ ...parameterTraceStatic, sent: sentParameters }) }
            : {}),
        },
        thinking: thinking || null,
        geminiParts: geminiParts ?? null,
        chatCompletionsReasoning: chatCompletionsReasoning ?? null,
        encryptedReasoning: encryptedReasoning ?? null,
        conversationCommandContent: sanitized.conversationCommandContent,
        ...(sanitized.roleplayActivity.length > 0 ? { roleplayCommandActivity: sanitized.roleplayActivity } : {}),
        ...(sanitized.hadRoleplayCommands ? { roleplayPrivateContext: true } : {}),
        [MULTI_SWIPE_EXTRA_KEY]: pendingMarker,
      });
    } catch (err) {
      logger.error(
        err,
        "[multi-swipe] Failed to persist candidate %d/%d for chat %s",
        candidate,
        totalCandidates,
        chatId,
      );
      summary.failed.push(candidate);
      break;
    }

    summary.appended.push({ index: appendedIndex, contentLength: sanitized.content.length });
    sendSseEvent(reply, {
      type: "swipe_appended",
      data: { messageId, index: appendedIndex, swipeCount: appendedIndex + 1 } as SwipeAppendedEvent,
    });
    sendSseEvent(reply, {
      type: "multi_swipe_progress",
      data: { messageId, current: candidate, total: totalCandidates, status: "saved" } as MultiSwipeProgressEvent,
    });
  }

  return summary;
}
