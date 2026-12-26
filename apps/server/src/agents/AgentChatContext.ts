import {
  type AgentProfile,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { isAgentChat } from "@t3tools/shared/agentChats";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as AgentItemsStore from "./AgentItemsStore.ts";
import * as AgentRegistryStore from "./AgentRegistryStore.ts";
import * as AgentTurnContext from "./AgentTurnContext.ts";
import { type AgentRecentChat, type AgentTurnGiven, renderAgentTurn } from "./AgentTurnUpdates.ts";

const toRecentChat = (agent: AgentProfile, shell: OrchestrationV2ThreadShell): AgentRecentChat => ({
  threadId: shell.id,
  title: shell.title,
  home: shell.id === agent.threadId,
  lastActivityAt: DateTime.toEpochMillis(
    shell.latestVisibleMessage?.updatedAt ?? shell.latestUserMessageAt ?? shell.createdAt,
  ),
  lastReply:
    shell.latestVisibleMessage?.role === "assistant" ? shell.latestVisibleMessage.text : null,
  working: shell.activeRunId !== null,
  workers: shell.runningSubagentCount ?? 0,
});

const make = Effect.gen(function* () {
  const store = yield* AgentRegistryStore.AgentRegistryStore;
  const itemsStore = yield* AgentItemsStore.AgentItemsStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const path = yield* Path.Path;
  // Lost on restart, which only means the next turn carries the full context again.
  const givenByThread = new Map<
    ThreadId,
    { readonly key: string; readonly given: AgentTurnGiven }
  >();

  const resolveForThread: AgentTurnContext.AgentTurnContextProviderShape["resolveForThread"] =
    Effect.fn("AgentChatContext.resolveForThread")(function* (input) {
      const { thread } = input;
      const snapshot = yield* store.getSnapshot;
      const found = snapshot.agents.find((candidate) => isAgentChat(candidate, thread));
      if (found === undefined) return undefined;
      yield* store.syncThreadModelSelection(thread.id, input.modelSelection);
      const { soul, memory, onboardingPending } = yield* store.readTurnDocuments(found);
      const [key, items, recentChats, now] = yield* Effect.all([
        input.heldContextKey,
        itemsStore.list(found.id),
        projections
          .getShellSnapshot({ projectId: found.projectId, worktreePath: found.folderPath })
          .pipe(
            Effect.map(({ threads }) =>
              threads
                .filter(
                  (shell) =>
                    shell.id !== thread.id &&
                    shell.deletedAt === null &&
                    // A chat nobody wrote in yet has nothing to tell.
                    shell.latestRunId !== null &&
                    isAgentChat(found, shell),
                )
                .map((shell) => toRecentChat(found, shell)),
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not read an agent's other chats", {
                agentId: found.id,
                cause,
              }).pipe(Effect.as([])),
            ),
          ),
        Clock.currentTimeMillis,
      ]);
      const held = givenByThread.get(thread.id);
      const turn = renderAgentTurn(
        {
          agent: found,
          home: thread.id === found.threadId,
          soulPath: path.join(found.folderPath, "SOUL.md"),
          memoryPath: path.join(found.folderPath, "MEMORY.md"),
          soul,
          memory,
          onboardingPending,
          recentChats,
          items,
          now,
        },
        key !== null && held?.key === key ? held.given : undefined,
      );
      return {
        text: turn.text,
        accepted: Effect.sync(() => {
          if (key === null) givenByThread.delete(thread.id);
          else givenByThread.set(thread.id, { key, given: turn.given });
        }),
        dropped: Effect.sync(() => void givenByThread.delete(thread.id)),
      };
    });

  return { resolveForThread };
});

export const layer = Layer.effect(AgentTurnContext.AgentTurnContextProvider, make);
