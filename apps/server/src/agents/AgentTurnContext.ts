import type { ModelSelection, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface AgentTurnContextProviderShape {
  /**
   * Returns inline agent identity/memory context for a turn running inside an agent's Home Chat,
   * or `undefined` for ordinary (non-agent) threads.
   */
  readonly resolveForThread: (input: {
    readonly threadId: ThreadId;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<string | undefined>;
}

/**
 * Optional turn-start hook so `ProviderTurnStartService` stays decoupled from `AgentService`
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
