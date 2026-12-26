import {
  AgentChatKind,
  AgentItem,
  AgentSaveItemInput,
  OrchestratorMcpFailure,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as AgentService from "../../../agents/AgentService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    AgentService.AgentService,
    ThreadManagementService.ThreadManagementService,
  ],
};

// Its own agent is implied by the calling chat.
const Item = AgentItem.mapFields(Struct.omit(["agentId"]));

const SaveItemTool = Tool.make("agent_save_item", {
  ...shared,
  description:
    "Add or change one of your items: a deliverable or decision the user is owed, shown to them and to all your chats. Omit `number` to add one, which needs `title`. Fields you omit keep their value. `needs_you` puts it in front of the user and needs the question in `note`; `waiting` needs what it waits on in `note`. Set `done` once the user has the result.",
  parameters: AgentSaveItemInput.mapFields(Struct.omit(["agentId"])),
  success: Schema.Struct({ item: Item }),
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideAgentChats);

const ListItemsTool = Tool.make("agent_list_items", {
  ...shared,
  description:
    "Read your items with their details, open ones first. `includeClosed` adds done and canceled ones.",
  parameters: Schema.Struct({ includeClosed: Schema.optionalKey(Schema.Boolean) }),
  success: Schema.Struct({ items: Schema.Array(Item) }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideAgentChats);

const StartChatTool = Tool.make("agent_start_chat", {
  ...shared,
  description:
    "Open another chat of yours, only when the user asks for it or agrees. `side` is a separate chat for one topic. `home` replaces your Home Chat with an empty one and keeps the old one as a separate chat. The new chat shares your files and items but not this conversation, so put what it needs in `message`, which starts its first turn; omit `message` to leave it for the user to begin. Do not also do that work here.",
  parameters: Schema.Struct({
    kind: AgentChatKind,
    title: Schema.optionalKey(
      TrimmedNonEmptyString.annotate({ description: "What a `side` chat is about." }),
    ),
    message: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    link: Schema.String,
    started: Schema.Boolean,
  }),
})
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideAgentChats);

export const AgentToolkit = Toolkit.make(SaveItemTool, ListItemsTool, StartChatTool);
