import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const AgentId = TrimmedNonEmptyString.pipe(Schema.brand("AgentId"));
export type AgentId = typeof AgentId.Type;

export const AgentGroupId = TrimmedNonEmptyString.pipe(Schema.brand("AgentGroupId"));
export type AgentGroupId = typeof AgentGroupId.Type;

export const AgentGroupPostId = TrimmedNonEmptyString.pipe(Schema.brand("AgentGroupPostId"));
export type AgentGroupPostId = typeof AgentGroupPostId.Type;

export const AgentPresetId = Schema.Literals([
  "research-analyst",
  "code-reviewer",
  "repo-maintainer",
  "study-notes",
  "daily-chief",
]);
export type AgentPresetId = typeof AgentPresetId.Type;

export const AgentIconId = Schema.Literals([
  "bot",
  "compass",
  "code-2",
  "wrench",
  "book-open",
  "calendar-check",
  "brain",
  "terminal",
]);
export type AgentIconId = typeof AgentIconId.Type;

export const AgentDocumentName = Schema.Literals(["SOUL.md", "MEMORY.md"]);
export type AgentDocumentName = typeof AgentDocumentName.Type;

export const AgentMemoryTidyUpSchedule = Schema.Literals(["nightly", "weekly", "off"]);
export type AgentMemoryTidyUpSchedule = typeof AgentMemoryTidyUpSchedule.Type;

export const AgentProfile = Schema.Struct({
  id: AgentId,
  name: TrimmedNonEmptyString,
  /** Mention token used in group chats (`@handle`); unique across agents on this server. */
  handle: TrimmedNonEmptyString,
  /** Directory name under `<stateDir>/agents/<slug>`. */
  slug: TrimmedNonEmptyString,
  bio: Schema.String,
  presetId: Schema.NullOr(AgentPresetId),
  icon: AgentIconId,
  projectId: ProjectId,
  /** The Home Chat. The agent's other chats are the listed threads that work in `folderPath`. */
  threadId: ThreadId,
  folderPath: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  /** True for scratch-created agents until their SOUL.md is personalized. */
  onboardingPending: Schema.Boolean,
  /** How often MEMORY.md is tidied overnight; absent means nightly. */
  memoryTidyUp: Schema.optional(AgentMemoryTidyUpSchedule),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AgentProfile = typeof AgentProfile.Type;

export const AgentGroupDeliveryStatus = Schema.Literals(["sent", "busy", "missing", "failed"]);
export type AgentGroupDeliveryStatus = typeof AgentGroupDeliveryStatus.Type;

export const AgentGroupDelivery = Schema.Struct({
  agentId: AgentId,
  agentName: TrimmedNonEmptyString,
  agentHandle: TrimmedNonEmptyString,
  threadId: ThreadId,
  status: AgentGroupDeliveryStatus,
  detail: Schema.NullOr(Schema.String),
  dispatchedMessageId: Schema.NullOr(MessageId),
});
export type AgentGroupDelivery = typeof AgentGroupDelivery.Type;

export const AgentGroupPost = Schema.Struct({
  id: AgentGroupPostId,
  text: TrimmedNonEmptyString,
  broadcast: Schema.Boolean,
  replyToPostId: Schema.NullOr(AgentGroupPostId),
  quotedAuthor: Schema.NullOr(Schema.String),
  quotedText: Schema.NullOr(Schema.String),
  deliveries: Schema.Array(AgentGroupDelivery),
  createdAt: IsoDateTime,
});
export type AgentGroupPost = typeof AgentGroupPost.Type;

export const AgentGroup = Schema.Struct({
  id: AgentGroupId,
  name: TrimmedNonEmptyString,
  memberIds: Schema.Array(AgentId),
  posts: Schema.Array(AgentGroupPost),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AgentGroup = typeof AgentGroup.Type;

/** Work an agent owes its owner, kept apart from what it remembers. */
export const AgentItemStatus = Schema.Literals([
  "planned",
  "working",
  "waiting",
  "needs_you",
  "done",
  "canceled",
]);
export type AgentItemStatus = typeof AgentItemStatus.Type;

export const AGENT_ITEM_TITLE_MAX_LENGTH = 160;
const AGENT_ITEM_TEXT_MAX_LENGTH = 1_000;
const AgentItemTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_ITEM_TITLE_MAX_LENGTH));
const AgentItemText = Schema.String.check(Schema.isMaxLength(AGENT_ITEM_TEXT_MAX_LENGTH));

export const AgentItem = Schema.Struct({
  agentId: AgentId,
  /** Counts up per agent and is never reused. */
  number: PositiveInt,
  title: AgentItemTitle,
  description: AgentItemText,
  /** How the owner will know it is finished. */
  doneMeans: AgentItemText,
  status: AgentItemStatus,
  /** What it waits on, what it needs from the owner, or how it ended. */
  note: AgentItemText,
  /** The chat that last worked on it. */
  threadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AgentItem = typeof AgentItem.Type;

/** The latest change a tidy-up made to an agent's MEMORY.md. */
export const AgentMemoryTidyUp = Schema.Struct({
  agentId: AgentId,
  /** The latest tidy-up that moved something. */
  last: Schema.NullOr(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      finishedAt: IsoDateTime,
      /** How many lines left MEMORY.md; `AgentFilesSnapshot` has their text. */
      movedLines: NonNegativeInt,
      undone: Schema.Boolean,
    }),
  ),
  /** Set while the latest overnight tidy-up failed. */
  failure: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      /** Failures in a row turned the schedule off. */
      turnedOff: Schema.Boolean,
    }),
  ),
});
export type AgentMemoryTidyUp = typeof AgentMemoryTidyUp.Type;

export const AgentsSnapshot = Schema.Struct({
  agents: Schema.Array(AgentProfile),
  groups: Schema.Array(AgentGroup),
  /** Every open item and the most recently closed ones. Absent from older servers. */
  items: Schema.optional(Schema.Array(AgentItem)),
  /** Each agent's latest tidy-up. Absent from older servers, which cannot open more chats either. */
  tidyUps: Schema.optional(Schema.Array(AgentMemoryTidyUp)),
  agentsRoot: TrimmedNonEmptyString,
  loadError: Schema.optional(Schema.NullOr(Schema.String)),
});
export type AgentsSnapshot = typeof AgentsSnapshot.Type;

export const AgentDocumentState = Schema.Struct({
  content: Schema.String,
  exists: Schema.Boolean,
  updatedAt: Schema.NullOr(IsoDateTime),
});
export type AgentDocumentState = typeof AgentDocumentState.Type;

export const AgentFilesSnapshot = Schema.Struct({
  agentId: AgentId,
  folderPath: TrimmedNonEmptyString,
  soul: AgentDocumentState,
  memory: AgentDocumentState,
  /** What the tidy-up with this id moved to the agent's `memory/` folder. Absent from older servers. */
  tidied: Schema.optional(
    Schema.NullOr(Schema.Struct({ id: Schema.String, lines: Schema.Array(Schema.String) })),
  ),
});
export type AgentFilesSnapshot = typeof AgentFilesSnapshot.Type;

export const AgentsSubscribeInput = Schema.Struct({});
export type AgentsSubscribeInput = typeof AgentsSubscribeInput.Type;

export const AgentCreateInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  bio: Schema.optional(Schema.String),
  presetId: Schema.optional(Schema.NullOr(AgentPresetId)),
  icon: Schema.optional(AgentIconId),
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
});
export type AgentCreateInput = typeof AgentCreateInput.Type;

export const AgentCreateResult = Schema.Struct({
  agent: AgentProfile,
});
export type AgentCreateResult = typeof AgentCreateResult.Type;

export const AgentUpdateInput = Schema.Struct({
  agentId: AgentId,
  name: Schema.optional(TrimmedNonEmptyString),
  bio: Schema.optional(Schema.String),
  icon: Schema.optional(AgentIconId),
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  onboardingPending: Schema.optional(Schema.Boolean),
  memoryTidyUp: Schema.optional(AgentMemoryTidyUpSchedule),
});
export type AgentUpdateInput = typeof AgentUpdateInput.Type;

export const AgentUpdateResult = Schema.Struct({
  agent: AgentProfile,
});
export type AgentUpdateResult = typeof AgentUpdateResult.Type;

export const AgentDeleteInput = Schema.Struct({
  agentId: AgentId,
  archiveThread: Schema.optional(Schema.Boolean),
  deleteFolder: Schema.optional(Schema.Boolean),
});
export type AgentDeleteInput = typeof AgentDeleteInput.Type;

export const AgentDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type AgentDeleteResult = typeof AgentDeleteResult.Type;

/** `side` opens another chat; `home` opens a fresh Home Chat and keeps the old one as a side chat. */
export const AgentChatKind = Schema.Literals(["side", "home"]);
export type AgentChatKind = typeof AgentChatKind.Type;

export const AgentStartChatInput = Schema.Struct({
  agentId: AgentId,
  kind: AgentChatKind,
  title: Schema.optional(TrimmedNonEmptyString),
});
export type AgentStartChatInput = typeof AgentStartChatInput.Type;

export const AgentStartChatResult = Schema.Struct({
  agent: AgentProfile,
  threadId: ThreadId,
});
export type AgentStartChatResult = typeof AgentStartChatResult.Type;

export const AgentSaveItemInput = Schema.Struct({
  agentId: AgentId,
  /** Omit to add an item, which then needs a title. */
  number: Schema.optional(PositiveInt),
  title: Schema.optional(AgentItemTitle),
  description: Schema.optional(AgentItemText),
  doneMeans: Schema.optional(AgentItemText),
  status: Schema.optional(AgentItemStatus),
  note: Schema.optional(AgentItemText),
});
export type AgentSaveItemInput = typeof AgentSaveItemInput.Type;

export const AgentSaveItemResult = Schema.Struct({ item: AgentItem });
export type AgentSaveItemResult = typeof AgentSaveItemResult.Type;

export const AgentTidyMemoryInput = Schema.Struct({
  agentId: AgentId,
  /** `undo` puts back the lines the latest tidy-up moved. */
  action: Schema.Literals(["run", "undo"]),
});
export type AgentTidyMemoryInput = typeof AgentTidyMemoryInput.Type;

export const AgentTidyMemoryResult = Schema.Struct({
  /** Lines moved out of MEMORY.md, or put back by an undo. */
  changedLines: NonNegativeInt,
});
export type AgentTidyMemoryResult = typeof AgentTidyMemoryResult.Type;

export const AgentReadFilesInput = Schema.Struct({
  agentId: AgentId,
});
export type AgentReadFilesInput = typeof AgentReadFilesInput.Type;

export const AgentWriteFileInput = Schema.Struct({
  agentId: AgentId,
  fileName: AgentDocumentName,
  content: Schema.String,
  expectedContent: Schema.optional(Schema.String),
});
export type AgentWriteFileInput = typeof AgentWriteFileInput.Type;

export const AgentGroupUpsertInput = Schema.Struct({
  id: Schema.optional(AgentGroupId),
  name: TrimmedNonEmptyString,
  memberIds: Schema.Array(AgentId),
  expectedName: Schema.optional(TrimmedNonEmptyString),
  expectedMemberIds: Schema.optional(Schema.Array(AgentId)),
});
export type AgentGroupUpsertInput = typeof AgentGroupUpsertInput.Type;

export const AgentGroupUpsertResult = Schema.Struct({
  group: AgentGroup,
});
export type AgentGroupUpsertResult = typeof AgentGroupUpsertResult.Type;

export const AgentGroupDeleteInput = Schema.Struct({
  groupId: AgentGroupId,
});
export type AgentGroupDeleteInput = typeof AgentGroupDeleteInput.Type;

export const AgentGroupDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type AgentGroupDeleteResult = typeof AgentGroupDeleteResult.Type;

export const AgentGroupPostMessageInput = Schema.Struct({
  groupId: AgentGroupId,
  text: TrimmedNonEmptyString,
  targetAgentIds: Schema.Array(AgentId),
  broadcast: Schema.optional(Schema.Boolean),
  replyToPostId: Schema.optional(Schema.NullOr(AgentGroupPostId)),
  quotedAuthor: Schema.optional(Schema.NullOr(Schema.String)),
  quotedText: Schema.optional(Schema.NullOr(Schema.String)),
  clientPostId: Schema.optional(AgentGroupPostId),
});
export type AgentGroupPostMessageInput = typeof AgentGroupPostMessageInput.Type;

export const AgentGroupPostMessageResult = Schema.Struct({
  post: AgentGroupPost,
});
export type AgentGroupPostMessageResult = typeof AgentGroupPostMessageResult.Type;

export const AgentErrorReason = Schema.Literals([
  "invalid",
  "not_found",
  "conflict",
  "io",
  "orchestration",
]);
export type AgentErrorReason = typeof AgentErrorReason.Type;

export class AgentError extends Schema.TaggedError<AgentError>()("AgentError", {
  reason: AgentErrorReason,
  message: Schema.String,
}) {}
