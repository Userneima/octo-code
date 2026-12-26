import { type AgentError, OrchestratorMcpFailure } from "@t3tools/contracts";
import { isOpenAgentItem } from "@t3tools/shared/agentChats";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";

import * as AgentService from "../../../agents/AgentService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { AgentToolkit } from "./tools.ts";

const failure = (error: AgentError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "invalid" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

const callingAgent = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const agents = yield* AgentService.AgentService;
  const threadId = scope.thread?.threadId;
  const agent = threadId === undefined ? Option.none() : yield* agents.agentOfThread(threadId);
  if (threadId === undefined || Option.isNone(agent)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This thread is not one of an agent's chats.",
    });
  }
  return { scope, agents, agent: agent.value, threadId };
});

export const layer = McpToolAccess.toLayer(AgentToolkit, {
  agent_save_item: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { agents, agent, threadId } = yield* callingAgent;
      const { item } = yield* agents
        .saveItem({ ...input, agentId: agent.id }, threadId)
        .pipe(Effect.mapError(failure));
      return { item: Struct.omit(item, ["agentId"]) };
    }),
  ),
  agent_list_items: McpToolAccess.readsAsCaller(({ includeClosed }) =>
    Effect.gen(function* () {
      const { agents, agent } = yield* callingAgent;
      const items = yield* agents.listItems(agent.id);
      return {
        items: items
          .filter((item) => includeClosed === true || isOpenAgentItem(item))
          .map((item) => Struct.omit(item, ["agentId"])),
      };
    }),
  ),
  agent_start_chat: McpToolAccess.startsThreads(
    () => ({}),
    ({ kind, title, message }, { runtimeMode, interactionMode }) =>
      Effect.gen(function* () {
        const { scope, agents, agent, threadId: opener } = yield* callingAgent;
        const { threadId } = yield* agents
          .startChat(
            { agentId: agent.id, kind, ...(title === undefined ? {} : { title }) },
            { threadId: opener, modes: { runtimeMode, interactionMode }, message },
          )
          .pipe(Effect.mapError(failure));
        return {
          threadId,
          link: McpInvocationContext.threadLinkFor(scope, threadId, title ?? agent.name),
          started: message !== undefined,
        };
      }),
    { refused: "An agent opens its chats only from its own environment." },
  ),
});
