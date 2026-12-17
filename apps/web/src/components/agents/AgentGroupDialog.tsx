import { useAtomValue } from "@effect/atom-react";
import {
  AgentGroupPostId,
  type AgentGroup,
  type AgentGroupDelivery,
  type AgentGroupId,
  type AgentGroupPost,
  type AgentId,
  type AgentProfile,
  type EnvironmentId,
} from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  ExternalLinkIcon,
  MegaphoneIcon,
  PencilIcon,
  ReplyIcon,
  SendIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { agentStatusTone, parseGroupMentions, toggleMemberMention } from "../../agents/agentLogic";
import {
  closeAgentDialog,
  openAgentGroupDialog,
  openCreateAgentDialog,
  useAgentsSnapshot,
} from "../../agents/useAgents";
import {
  useThreadHistory,
  useThreadProjection,
  useVisibleThreadShells,
} from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn, randomUUID } from "../../lib/utils";
import { SidebarThreadFamilyMount } from "../sidebar/SidebarChildThreads";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { AgentAvatar } from "./AgentIcon";

interface QuotedSnippet {
  readonly replyToPostId: AgentGroupPost["id"] | null;
  readonly author: string;
  readonly text: string;
}

export function AgentGroupDialog({
  environmentId,
  groupId,
}: {
  readonly environmentId: EnvironmentId;
  readonly groupId: AgentGroupId | null;
}) {
  const { snapshot } = useAgentsSnapshot(environmentId);
  const group =
    groupId === null
      ? null
      : (snapshot.groups.find((candidate) => candidate.id === groupId) ?? null);
  const [editing, setEditing] = useState(group === null);

  if (editing || group === null) {
    return (
      <GroupEditorDialog
        key={group?.id ?? "new"}
        environmentId={environmentId}
        agents={snapshot.agents}
        existingGroup={group}
        onCancel={() => {
          if (group !== null) setEditing(false);
          else closeAgentDialog();
        }}
        onSaved={(saved) => {
          setEditing(false);
          openAgentGroupDialog(environmentId, saved.id);
        }}
      />
    );
  }

  return (
    <GroupChatDialog
      key={group.id}
      environmentId={environmentId}
      group={group}
      agents={snapshot.agents}
      onEdit={() => setEditing(true)}
    />
  );
}

function GroupEditorDialog({
  environmentId,
  agents,
  existingGroup,
  onCancel,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<AgentProfile>;
  readonly existingGroup: AgentGroup | null;
  readonly onCancel: () => void;
  readonly onSaved: (group: AgentGroup) => void;
}) {
  const gt = useGT();
  const upsertGroup = useAtomCommand(serverEnvironment.upsertAgentGroup, { reportFailure: false });
  const deleteGroup = useAtomCommand(serverEnvironment.deleteAgentGroup, { reportFailure: false });
  const canUpsertGroup = useAtomValue(
    serverEnvironment.upsertAgentGroup.permissionAtom(environmentId),
  );
  const canDeleteGroup = useAtomValue(
    serverEnvironment.deleteAgentGroup.permissionAtom(environmentId),
  );

  const [initialGroup] = useState(() => existingGroup);
  const [name, setName] = useState(existingGroup?.name ?? "");
  const [memberIds, setMemberIds] = useState<ReadonlyArray<AgentId>>(
    existingGroup?.memberIds ?? [],
  );
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleMember = (agentId: AgentId, checked: boolean) => {
    setMemberIds((current) =>
      checked
        ? current.includes(agentId)
          ? current
          : [...current, agentId]
        : current.filter((id) => id !== agentId),
    );
  };

  const trimmedName = name.trim();
  const canSave = !saving && canUpsertGroup && trimmedName.length > 0 && memberIds.length >= 2;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    const result = await upsertGroup({
      environmentId,
      input: {
        ...(existingGroup !== null && initialGroup !== null
          ? {
              id: existingGroup.id,
              expectedName: initialGroup.name,
              expectedMemberIds: initialGroup.memberIds,
            }
          : {}),
        name: trimmedName,
        memberIds,
      },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setError(err instanceof Error ? err.message : gt`Could not save group.`);
      return;
    }
    onSaved(result.value.group);
  };

  const handleDelete = async () => {
    if (existingGroup === null) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    const result = await deleteGroup({
      environmentId,
      input: { groupId: existingGroup.id },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setError(err instanceof Error ? err.message : gt`Could not delete group.`);
      return;
    }
    closeAgentDialog();
    toastManager.add({
      type: "success",
      title: gt`Deleted ${{ name: existingGroup.name }}`,
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onCancel()}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <UsersIcon className="size-5 text-primary" />
              {existingGroup ? <T>Group settings</T> : <T>New group</T>}
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Coordinate multiple agents together with @mentions, broadcasts, and quoted replies.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <form
            id="agent-group-editor-form"
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <label className="grid gap-1.5 text-sm">
              <span className="font-medium text-foreground">
                <T>Group name</T>
              </span>
              <Input
                autoFocus
                required
                maxLength={60}
                disabled={saving}
                placeholder={gt`e.g. Release Council`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>

            <div className="grid gap-2 text-sm">
              <span className="font-medium text-foreground">
                <T>Members (choose at least 2 agents)</T>
              </span>
              {agents.length < 2 ? (
                <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                  <T>Create at least two agents first to form a multi-agent group.</T>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openCreateAgentDialog({ environmentId })}
                  >
                    <T>New agent</T>
                  </Button>
                </div>
              ) : (
                <div className="grid gap-1.5">
                  {agents.map((agent) => {
                    const checked = memberIds.includes(agent.id);
                    return (
                      <label
                        key={agent.id}
                        className={cn(
                          "flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 transition-colors",
                          checked
                            ? "border-primary/50 bg-primary/6"
                            : "border-border/70 hover:bg-accent/50",
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={saving}
                          onCheckedChange={(next) => toggleMember(agent.id, next === true)}
                        />
                        <AgentAvatar icon={agent.icon} size="xs" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">
                            {agent.name}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {`@${agent.handle}`}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            {error ? (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>

        <DialogFooter>
          {existingGroup ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={!canDeleteGroup || saving}
              onClick={() => void handleDelete()}
            >
              <Trash2Icon className="size-3.5" />
              {confirmDelete ? gt`Confirm delete` : gt`Delete group`}
            </Button>
          ) : null}
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form="agent-group-editor-form" disabled={!canSave}>
            {saving ? <Spinner size="sm" /> : null}
            {existingGroup ? <T>Save group</T> : <T>Create group</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function GroupChatDialog({
  environmentId,
  group,
  agents,
  onEdit,
}: {
  readonly environmentId: EnvironmentId;
  readonly group: AgentGroup;
  readonly agents: ReadonlyArray<AgentProfile>;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const postMessage = useAtomCommand(serverEnvironment.postAgentGroupMessage, {
    reportFailure: false,
  });
  const canPost = useAtomValue(
    serverEnvironment.postAgentGroupMessage.permissionAtom(environmentId),
  );
  const canEditGroup = useAtomValue(
    serverEnvironment.upsertAgentGroup.permissionAtom(environmentId),
  );

  const threads = useVisibleThreadShells();
  const threadByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );

  const memberById = new Map(agents.map((agent) => [agent.id, agent] as const));
  const members = group.memberIds
    .map((id) => memberById.get(id))
    .filter((agent): agent is AgentProfile => agent !== undefined);

  const [text, setText] = useState("");
  const [quote, setQuote] = useState<QuotedSnippet | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingPostIdRef = useRef<AgentGroupPostId | null>(null);

  const parsed = parseGroupMentions(text, members);
  const mentionedIds = new Set(parsed.mentionedMembers.map((member) => member.id));
  const effectiveTargets = parsed.mentionedMembers.length > 0 ? parsed.mentionedMembers : members;
  const hasUnknownMentions = parsed.unknownMentions.length > 0;
  const canSendMentioned =
    !sending &&
    canPost &&
    members.length > 0 &&
    parsed.strippedBody.length > 0 &&
    !hasUnknownMentions &&
    effectiveTargets.length > 0;
  const canBroadcastAll =
    !sending &&
    canPost &&
    members.length > 1 &&
    text.trim().length > 0 &&
    parsed.mentionedMembers.length > 0;

  const openAgentHomeChat = (agent: AgentProfile) => {
    closeAgentDialog();
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, agent.threadId)),
    });
  };

  const dispatch = async (forceBroadcast: boolean) => {
    const body = forceBroadcast ? text.trim() : parsed.strippedBody;
    const targets = forceBroadcast ? members : effectiveTargets;
    if (sending || body.length === 0 || targets.length === 0) return;
    setSending(true);
    setError(null);
    const isBroadcast = forceBroadcast || parsed.mentionedMembers.length === 0;
    const clientPostId =
      pendingPostIdRef.current ?? AgentGroupPostId.make(`group-post:${randomUUID()}`);
    pendingPostIdRef.current = clientPostId;
    const result = await postMessage({
      environmentId,
      input: {
        groupId: group.id,
        text: text.trim(),
        targetAgentIds: targets.map((member) => member.id),
        broadcast: isBroadcast && targets.length > 1,
        clientPostId,
        ...(quote !== null
          ? {
              replyToPostId: quote.replyToPostId,
              quotedAuthor: quote.author,
              quotedText: quote.text,
            }
          : {}),
      },
    });
    setSending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      setError(err instanceof Error ? err.message : gt`Could not send message to group.`);
      return;
    }
    pendingPostIdRef.current = null;
    const deliveries = result.value.post.deliveries;
    const sentCount = deliveries.filter((entry) => entry.status === "sent").length;
    if (sentCount > 0) {
      setText("");
      setQuote(null);
    }
    const skipped = deliveries.filter((entry) => entry.status !== "sent");
    if (skipped.length > 0) {
      setError(
        gt`Some members could not receive the message: ${{
          names: skipped.map((entry) => `@${entry.agentHandle}`).join(", "),
        }}`,
      );
    }
  };

  const postsNewestFirst = [...group.posts].reverse();

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && closeAgentDialog()}>
      <DialogPopup className="sm:max-w-2xl">
        {members.map((member) => (
          <SidebarThreadFamilyMount
            key={member.id}
            threadKey={scopedThreadKey(scopeThreadRef(environmentId, member.threadId))}
          />
        ))}

        <DialogHeader>
          <DialogTitle>
            <span className="flex min-w-0 items-center justify-between gap-2 pe-6">
              <span className="flex min-w-0 items-center gap-2">
                <UsersIcon className="size-5 shrink-0 text-primary" />
                <span className="truncate">{group.name}</span>
                <Badge size="sm" variant="secondary">
                  {members.length}
                </Badge>
              </span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={sending || !canEditGroup}
                onClick={onEdit}
              >
                <PencilIcon className="size-3.5" />
                <T>Members</T>
              </Button>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Mention specific agents with @handle or leave unmentioned to broadcast to everyone.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {members.map((member) => {
                const thread = threadByKey.get(
                  scopedThreadKey(scopeThreadRef(environmentId, member.threadId)),
                );
                const tone = agentStatusTone(thread);
                const selected = mentionedIds.has(member.id);
                return (
                  <div key={member.id} className="inline-flex items-center gap-0.5">
                    <Button
                      type="button"
                      size="xs"
                      variant={selected ? "secondary" : "outline"}
                      aria-pressed={selected}
                      disabled={sending}
                      onClick={() => {
                        pendingPostIdRef.current = null;
                        setText((value) => toggleMemberMention(value, member.handle));
                      }}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-1.5 rounded-full",
                          tone === "working"
                            ? "bg-info"
                            : tone === "needs-you"
                              ? "bg-warning"
                              : tone === "missing"
                                ? "bg-muted-foreground/40"
                                : "bg-success",
                        )}
                      />
                      {`@${member.handle}`}
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Open ${{ name: member.name }} home chat`}
                      title={gt`Open ${{ name: member.name }} home chat`}
                      onClick={() => openAgentHomeChat(member)}
                    >
                      <ExternalLinkIcon className="size-3" />
                    </Button>
                  </div>
                );
              })}
            </div>

            {quote !== null ? (
              <div className="flex items-start justify-between gap-2 rounded-lg border bg-muted/50 px-3 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  <span className="font-medium text-foreground">
                    {gt`Quoting ${{ author: quote.author }}`}
                  </span>
                  <p className="mt-0.5 line-clamp-2 text-muted-foreground">{quote.text}</p>
                </div>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Clear quote`}
                  onClick={() => {
                    pendingPostIdRef.current = null;
                    setQuote(null);
                  }}
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            ) : null}

            <div className="grid gap-2">
              <Textarea
                rows={3}
                aria-label={gt`Message group`}
                disabled={sending || !canPost || members.length === 0}
                placeholder={gt`Write a message… use @handle to address specific agents, or send to everyone.`}
                value={text}
                onChange={(event) => {
                  pendingPostIdRef.current = null;
                  setText(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.key === "Enter" &&
                    canSendMentioned
                  ) {
                    event.preventDefault();
                    void dispatch(false);
                  }
                }}
              />

              {hasUnknownMentions ? (
                <p role="alert" className="text-xs text-destructive">
                  {gt`Unknown @mention: ${{
                    handles: parsed.unknownMentions.map((h) => `@${h}`).join(", "),
                  }}`}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 text-xs text-muted-foreground">
                  {effectiveTargets.length === 0
                    ? gt`Add agents to this group to start chatting.`
                    : parsed.mentionedMembers.length > 0
                      ? gt`Delivering to ${{
                          targets: effectiveTargets.map((m) => `@${m.handle}`).join(", "),
                        }}`
                      : gt`Broadcasting to all (${{ count: effectiveTargets.length }})`}
                </span>
                <div className="flex items-center gap-1.5">
                  {canBroadcastAll ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={sending}
                      onClick={() => void dispatch(true)}
                    >
                      <MegaphoneIcon className="size-3.5" />
                      {gt`Send to all (${{ count: members.length }})`}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canSendMentioned}
                    onClick={() => void dispatch(false)}
                  >
                    {sending ? <Spinner size="sm" /> : <SendIcon className="size-3.5" />}
                    {parsed.mentionedMembers.length === 0 && effectiveTargets.length > 1
                      ? gt`Send to all (${{ count: effectiveTargets.length }})`
                      : gt`Send (${{ count: effectiveTargets.length }})`}
                  </Button>
                </div>
              </div>

              {error ? (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>

            <div className="grid gap-3 border-t pt-3">
              {postsNewestFirst.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">
                  <T>
                    No group messages yet. Each delivery runs in the member&apos;s own home chat
                    with its full SOUL.md and MEMORY.md context.
                  </T>
                </p>
              ) : (
                postsNewestFirst.map((post) => (
                  <GroupPostCard
                    key={post.id}
                    environmentId={environmentId}
                    post={post}
                    memberById={memberById}
                    sending={sending}
                    onOpenThread={(threadId) => {
                      closeAgentDialog();
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
                      });
                    }}
                    onQuote={(snippet) => {
                      pendingPostIdRef.current = null;
                      setQuote(snippet);
                    }}
                  />
                ))
              )}
            </div>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function GroupPostCard({
  environmentId,
  post,
  memberById,
  sending,
  onOpenThread,
  onQuote,
}: {
  readonly environmentId: EnvironmentId;
  readonly post: AgentGroupPost;
  readonly memberById: ReadonlyMap<AgentId, AgentProfile>;
  readonly sending: boolean;
  readonly onOpenThread: (threadId: AgentProfile["threadId"]) => void;
  readonly onQuote: (snippet: QuotedSnippet) => void;
}) {
  const gt = useGT();
  return (
    <article className="grid gap-2.5 rounded-xl border border-border/70 bg-card/40 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          {post.quotedText ? (
            <blockquote className="border-l-2 border-primary/40 ps-2 text-xs text-muted-foreground">
              {post.quotedAuthor ? <strong className="me-1">{post.quotedAuthor}:</strong> : null}
              <span className="line-clamp-2">{post.quotedText}</span>
            </blockquote>
          ) : null}
          <p className="text-sm whitespace-pre-wrap wrap-anywhere text-foreground">{post.text}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {post.broadcast ? (
            <Badge size="sm" variant="secondary">
              <T>Broadcast</T>
            </Badge>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={sending}
            onClick={() =>
              onQuote({
                replyToPostId: post.id,
                author: gt`You`,
                text: post.text,
              })
            }
          >
            <ReplyIcon className="size-3" />
            <T>Quote</T>
          </Button>
        </div>
      </div>

      <div className="grid gap-2 border-t border-border/60 pt-2">
        {post.deliveries.map((delivery) => (
          <GroupDeliveryRow
            key={`${post.id}:${delivery.agentId}`}
            environmentId={environmentId}
            postId={post.id}
            delivery={delivery}
            agent={memberById.get(delivery.agentId) ?? null}
            sending={sending}
            onOpenThread={() => onOpenThread(delivery.threadId)}
            onQuote={onQuote}
          />
        ))}
      </div>
    </article>
  );
}

function GroupDeliveryRow({
  environmentId,
  postId,
  delivery,
  agent,
  sending,
  onOpenThread,
  onQuote,
}: {
  readonly environmentId: EnvironmentId;
  readonly postId: AgentGroupPost["id"];
  readonly delivery: AgentGroupDelivery;
  readonly agent: AgentProfile | null;
  readonly sending: boolean;
  readonly onOpenThread: () => void;
  readonly onQuote: (snippet: QuotedSnippet) => void;
}) {
  const gt = useGT();
  const ref = scopeThreadRef(environmentId, delivery.threadId);
  const projection = useThreadProjection(ref)?.projection;
  const history = useThreadHistory(ref);
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    reportFailure: false,
  });

  const userMessage =
    delivery.dispatchedMessageId === null
      ? undefined
      : projection?.messages.find((message) => message.id === delivery.dispatchedMessageId);
  const run = userMessage?.runId
    ? projection?.runs.find((candidate) => candidate.id === userMessage.runId)
    : undefined;
  const runFailed =
    run?.status === "failed" || run?.status === "interrupted" || run?.status === "cancelled";
  const runMessages = userMessage?.runId
    ? projection?.messages.filter((message) => message.runId === userMessage.runId)
    : undefined;
  const mixed = runMessages?.some(
    (message) => message.role === "user" && message.id !== delivery.dispatchedMessageId,
  );
  const replyText =
    mixed || !runMessages
      ? null
      : runMessages
          .filter((message) => message.role === "assistant")
          .map((message) => message.text)
          .join("\n")
          .trim() || null;

  return (
    <div className="grid gap-1.5 rounded-lg bg-muted/40 px-2.5 py-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {agent ? <AgentAvatar icon={agent.icon} size="xs" /> : null}
          <span className="truncate font-medium text-foreground">{`@${delivery.agentHandle}`}</span>
          {delivery.status !== "sent" ? (
            <Badge size="sm" variant={delivery.status === "busy" ? "warning" : "error"}>
              {delivery.status === "busy"
                ? gt`Busy`
                : delivery.status === "missing"
                  ? gt`Unavailable`
                  : gt`Failed`}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {replyText ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={sending}
              onClick={() =>
                onQuote({
                  replyToPostId: postId,
                  author: `@${delivery.agentHandle}`,
                  text: replyText,
                })
              }
            >
              <ReplyIcon className="size-3" />
              <T>Quote reply</T>
            </Button>
          ) : null}
          <Button type="button" size="xs" variant="ghost" onClick={onOpenThread}>
            <ExternalLinkIcon className="size-3" />
            <T>Home chat</T>
          </Button>
        </div>
      </div>

      {delivery.status !== "sent" ? (
        <p className="text-muted-foreground">{delivery.detail ?? gt`Not delivered.`}</p>
      ) : !userMessage ? (
        history.hasMoreHistory || history.gaps?.length ? (
          <div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={history.loading}
              onClick={() => {
                if (delivery.dispatchedMessageId === null) return;
                void loadEarlier({
                  environmentId,
                  input: {
                    threadId: delivery.threadId,
                    throughEntryId: delivery.dispatchedMessageId,
                    detach: true,
                  },
                });
              }}
            >
              {history.loading ? gt`Loading earlier turns…` : gt`Load reply`}
            </Button>
          </div>
        ) : (
          <p className="text-muted-foreground">
            {projection ? gt`Waiting for reply…` : gt`Loading conversation…`}
          </p>
        )
      ) : mixed ? (
        <p className="text-muted-foreground">
          <T>Multiple turns merged. Open home chat to read full reply.</T>
        </p>
      ) : replyText ? (
        <div className="space-y-1.5">
          <p className="max-h-52 overflow-auto whitespace-pre-wrap wrap-anywhere text-foreground/90">
            {replyText}
          </p>
          {runFailed ? (
            <p className="text-destructive">
              <T>Run failed before completing. Open home chat to inspect.</T>
            </p>
          ) : null}
        </div>
      ) : runFailed ? (
        <p className="text-destructive">
          <T>Run failed. Open home chat to inspect.</T>
        </p>
      ) : (
        <p className="text-muted-foreground">
          <T>Thinking…</T>
        </p>
      )}
    </div>
  );
}
