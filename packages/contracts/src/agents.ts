import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  MessageId,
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
  threadId: ThreadId,
  folderPath: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  /** True for scratch-created agents until their SOUL.md is personalized. */
  onboardingPending: Schema.Boolean,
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

export const AgentsSnapshot = Schema.Struct({
  agents: Schema.Array(AgentProfile),
  groups: Schema.Array(AgentGroup),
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
