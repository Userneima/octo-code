import type { ModelSelection, OrchestrationV2AppThread } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface AgentTurnContextResult {
  /** Empty when the session already holds everything this turn would tell it. */
  readonly text: string;
  /** Run once the provider accepted the turn, so a refused turn's text is sent again. */
  readonly accepted: Effect.Effect<void>;
  /** Run when an accepted turn's prompt was dropped after all: the session never got this text. */
  readonly dropped: Effect.Effect<void>;
}

export interface AgentTurnContextProviderShape {
  /**
   * Returns the inline agent context for a turn in one of an agent's chats, or `undefined` for
   * ordinary (non-agent) threads.
   */
  readonly resolveForThread: (input: {
    readonly thread: Pick<
      OrchestrationV2AppThread,
      "id" | "projectId" | "worktreePath" | "lineage"
    >;
    readonly modelSelection: ModelSelection;
    /**
     * Names the provider session's context; it changes when the session loses earlier turns. Null
     * when that cannot be known, and then every turn carries the full context.
     */
    readonly heldContextKey: Effect.Effect<string | null>;
  }) => Effect.Effect<AgentTurnContextResult | undefined>;
}

/**
 * Optional turn-start hook so `ProviderTurnStartService` stays decoupled from the agent store
 * and existing orchestration tests do not need an agent store layer.
 */
export class AgentTurnContextProvider extends Context.Reference<AgentTurnContextProviderShape>(
  "t3/agents/AgentTurnContextProvider",
  {
    defaultValue: () => ({
      resolveForThread: () => Effect.undefined,
    }),
  },
) {}
