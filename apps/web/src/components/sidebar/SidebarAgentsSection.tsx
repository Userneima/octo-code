import { useAtomValue } from "@effect/atom-react";
import {
  isListedThreadLineage,
  type AgentGroup,
  type AgentProfile,
  type AgentsSnapshot,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  agentChats,
  agentHasItemForUser,
  agentNeeds,
  agentsSupportChats,
  type AgentChats,
} from "@t3tools/client-runtime/state/agents";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { isAgentChat } from "@t3tools/shared/agentChats";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  BellRingIcon,
  BotIcon,
  ChevronDownIcon,
  FileTextIcon,
  ListChecksIcon,
  MoreHorizontalIcon,
  NotebookPenIcon,
  PlusIcon,
  RotateCcwIcon,
  Settings2Icon,
  SquarePenIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import {
  agentAttentionKind,
  agentThreadsDot,
  clearLegacyAgentRooms,
  dismissLegacyNotice,
  isLegacyNoticeDismissed,
  readLegacyAgentRoomsSummary,
} from "../../agents/agentLogic";
import {
  openAgentGroupDialog,
  openAgentNeedsYouDialog,
  openAgentProfileDialog,
  openCreateAgentDialog,
  useAgentsSnapshot,
  usePrimaryAgentsEnvironmentId,
  useStartAgentChat,
} from "../../agents/useAgents";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { useConnectedEnvironmentIds, useEnvironment } from "../../state/environments";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "../../lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { AgentAvatar } from "../agents/AgentIcon";
import { canShareWithGuestAtom } from "../chat/guestShareAvailability";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { useSidebarMobile } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { FOLDER_DOT_CLASS_NAME, FOLDER_DOT_LABEL } from "./SidebarProjectFolderHeader";
import { TopStatusIcon } from "./SidebarThreadRow";

const SOUL_LABEL = "SOUL.md";
const MEMORY_LABEL = "MEMORY.md";

export function SidebarAgentsSection({
  activeThreadKey,
}: {
  readonly activeThreadKey: string | null;
}) {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const environmentId = usePrimaryAgentsEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const otherEnvironmentIds = connectedIds.filter((id) => id !== environmentId);
  const { snapshot, loading, error } = useAgentsSnapshot(environmentId);
  const canCreateAgent = useAtomValue(serverEnvironment.createAgent.permissionAtom(environmentId));
  const canManageGroups = useAtomValue(
    serverEnvironment.upsertAgentGroup.permissionAtom(environmentId),
  );
  const threads = useVisibleThreadShells();
  const projects = useProjects();

  const [expanded, setExpanded] = useState(true);
  const [legacySummary, setLegacySummary] = useState(() =>
    isLegacyNoticeDismissed() ? null : readLegacyAgentRoomsSummary(),
  );

  if (environmentId === null) return null;

  const loadError = snapshot.loadError ?? null;
  const canCreate = canCreateAgent && loadError === null;
  const canCreateGroup = canManageGroups && loadError === null && snapshot.agents.length >= 2;

  const needsYouCount = agentNeeds(environmentId, snapshot, threads).length;

  const agentProjectKeys = new Set(
    projects
      .filter((project) => project.isAgents)
      .map((project) => `${project.environmentId}:${project.id}`),
  );
  const agentThreads = threads.filter(
    (thread) =>
      agentProjectKeys.has(`${thread.environmentId}:${thread.projectId}`) &&
      thread.archivedAt === null &&
      isListedThreadLineage(thread.lineage),
  );

  const closeMobileSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };

  return (
    <section
      aria-label={gt`Agents`}
      data-sidebar-agents-section="true"
      className="mb-1 border-b border-sidebar-border/60 pb-2"
    >
      <div className="flex h-8 items-center gap-1 px-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-1 text-left text-xs font-medium text-sidebar-muted-foreground transition-colors hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden="true"
            className={cn("size-3 shrink-0 transition-transform", !expanded && "-rotate-90")}
          />
          <span className="truncate">
            <T>Agents</T>
          </span>
          {snapshot.agents.length > 0 ? (
            <span className="text-2xs tabular-nums text-sidebar-muted-foreground/75">
              {snapshot.agents.length}
            </span>
          ) : null}
          {expanded ? null : <CollapsedAgentsDot threads={agentThreads} />}
        </button>

        {needsYouCount > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={gt`Needs you (${{ count: needsYouCount }})`}
            onClick={() => {
              closeMobileSidebar();
              openAgentNeedsYouDialog(environmentId);
            }}
          >
            <Badge size="sm" variant="warning">
              <BellRingIcon className="size-2.5" />
              {needsYouCount}
            </Badge>
          </Button>
        ) : null}

        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Add agent or group`}
                data-sidebar-agents-add="true"
              />
            }
          >
            <PlusIcon className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="end" side="bottom">
            <MenuItem
              disabled={!canCreate}
              onClick={() => {
                closeMobileSidebar();
                openCreateAgentDialog({ environmentId });
              }}
            >
              <BotIcon />
              <T>New agent</T>
            </MenuItem>
            <MenuItem
              disabled={!canCreateGroup}
              onClick={() => {
                closeMobileSidebar();
                openAgentGroupDialog(environmentId, null);
              }}
            >
              <UsersIcon />
              <T>New group</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                closeMobileSidebar();
                openAgentNeedsYouDialog(environmentId);
              }}
            >
              <BellRingIcon />
              <span>
                <T>Needs you</T>
              </span>
              {needsYouCount > 0 ? (
                <Badge size="sm" variant="warning" className="ms-auto">
                  {needsYouCount}
                </Badge>
              ) : null}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      {expanded ? (
        <div className="mt-0.5 flex flex-col gap-0.5 px-1">
          {legacySummary !== null ? (
            <div className="mx-1 mb-1.5 rounded-lg border border-sidebar-border bg-sidebar-control-surface p-2 text-xs">
              <div className="flex items-start justify-between gap-1.5">
                <p className="text-sidebar-foreground/90">
                  <T>
                    Agents now live in local folders with SOUL.md and MEMORY.md. Previous browser
                    bindings are no longer used.
                  </T>
                </p>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Dismiss notice`}
                  onClick={() => {
                    dismissLegacyNotice();
                    setLegacySummary(null);
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    clearLegacyAgentRooms();
                    setLegacySummary(null);
                  }}
                >
                  <T>Clear legacy data</T>
                </Button>
              </div>
            </div>
          ) : null}

          {snapshot.agents.length === 0 ? (
            loading ? (
              <div className="mx-1 flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs text-sidebar-muted-foreground">
                <Spinner size="xs" className="shrink-0" />
                <span className="truncate">
                  <T>Loading agents…</T>
                </span>
              </div>
            ) : error !== null ? (
              <p className="mx-1 rounded-lg px-2.5 py-2 text-xs text-sidebar-muted-foreground">
                <T>Agents unavailable right now.</T>
              </p>
            ) : loadError !== null ? (
              <p className="mx-1 rounded-lg border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive">
                <T>
                  Agents registry could not be loaded. Fix registry.json before creating agents.
                </T>
              </p>
            ) : (
              <button
                type="button"
                disabled={!canCreate}
                data-sidebar-create-first-agent="true"
                onClick={() => {
                  closeMobileSidebar();
                  openCreateAgentDialog({ environmentId });
                }}
                className="mx-1 flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-sidebar-border/80 px-2.5 py-2 text-left text-xs text-sidebar-muted-foreground transition-colors hover:border-sidebar-border hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <BotIcon className="size-3.5 shrink-0 text-primary" />
                <span className="min-w-0 flex-1 truncate">
                  <T>Create your first agent</T>
                </span>
              </button>
            )
          ) : (
            <SidebarAgentRowsList
              environmentId={environmentId}
              snapshot={snapshot}
              activeThreadKey={activeThreadKey}
              threads={threads}
              closeMobileSidebar={closeMobileSidebar}
            />
          )}

          {snapshot.groups.length > 0 ? (
            <div className="mt-1 border-t border-sidebar-border/40 pt-1">
              <SidebarAgentGroupsList
                environmentId={environmentId}
                groups={snapshot.groups}
                closeMobileSidebar={closeMobileSidebar}
              />
            </div>
          ) : null}

          {otherEnvironmentIds.map((otherEnvironmentId) => (
            <SecondaryEnvironmentAgentsBlock
              key={otherEnvironmentId}
              environmentId={otherEnvironmentId}
              activeThreadKey={activeThreadKey}
              threads={threads}
              closeMobileSidebar={closeMobileSidebar}
            />
          ))}

          {projects
            .filter((project) => project.isAgents)
            .map((project) => (
              <UnlistedAgentThreads
                key={`${project.environmentId}:${project.id}`}
                environmentId={project.environmentId}
                projectId={project.id}
                activeThreadKey={activeThreadKey}
                threads={threads}
                closeMobileSidebar={closeMobileSidebar}
              />
            ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The thread list leaves out every thread in the agents' project, so the ones the registry does
 * not name are listed here: all of them while it is offline or unreadable, and otherwise the chat
 * a removed agent left behind.
 */
function UnlistedAgentThreads({
  environmentId,
  projectId,
  activeThreadKey,
  threads,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly activeThreadKey: string | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly closeMobileSidebar: () => void;
}) {
  const { snapshot, loading } = useAgentsSnapshot(environmentId);
  if (loading) return null;
  const unlisted = threads.filter(
    (thread) =>
      thread.environmentId === environmentId &&
      thread.projectId === projectId &&
      thread.archivedAt === null &&
      !snapshot.agents.some((agent) => isAgentChat(agent, thread)) &&
      isListedThreadLineage(thread.lineage),
  );
  if (unlisted.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5">
      {unlisted.map((thread) => (
        <AgentChatRow
          key={thread.id}
          thread={thread}
          isActive={activeThreadKey === scopedThreadKey(scopeThreadRef(environmentId, thread.id))}
          closeMobileSidebar={closeMobileSidebar}
        />
      ))}
    </ul>
  );
}

/** An agent's chat is in no thread list, so its row says what a thread row would. */
function AgentStatusMark({
  thread,
  hasItemForUser = false,
}: {
  readonly thread: EnvironmentThreadShell | undefined;
  readonly hasItemForUser?: boolean;
}) {
  const gt = useGT();
  const localLastVisitedAt = useUiStateStore((state) =>
    thread
      ? state.threadLastVisitedAtById[
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
        ]
      : undefined,
  );
  const visited =
    !thread || thread.deletedAt || thread.archivedAt
      ? null
      : {
          ...thread,
          lastVisitedAt:
            resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt) ?? null,
        };
  const dot = hasItemForUser ? "attention" : visited && agentThreadsDot([visited]);
  const mark =
    dot === "attention"
      ? { label: gt`Needs you`, icon: "input" as const, className: "text-warning-foreground" }
      : dot === "failed"
        ? {
            label: gt({ context: "thread status" })`Failed`,
            icon: "failed" as const,
            className: "text-error-foreground",
          }
        : dot === "unread"
          ? {
              label: gt({ context: "thread status" })`Done`,
              icon: "done" as const,
              className: "text-success-foreground",
            }
          : dot === "working"
            ? {
                label: gt({ context: "thread status" })`Working`,
                icon: "working" as const,
                className: "text-info-foreground",
              }
            : visited && resolveThreadListRowStatus(visited) === "waiting"
              ? {
                  label: gt({ context: "thread status" })`Waiting`,
                  icon: "waiting" as const,
                  className: "text-muted-foreground",
                }
              : null;
  if (mark === null) return null;
  return (
    <span
      className={cn("inline-flex shrink-0 items-center gap-1 text-xs font-medium", mark.className)}
    >
      <TopStatusIcon icon={mark.icon} className="size-3" />
      {mark.label}
    </span>
  );
}

/** Stands in for the rows' status while the section is collapsed. */
function CollapsedAgentsDot({
  threads,
}: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}) {
  const m = useMessages();
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = agentThreadsDot(
    threads.map((thread) => ({
      ...thread,
      lastVisitedAt:
        resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
        ) ?? null,
    })),
  );
  if (dot === null) return null;
  return (
    <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
      <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
    </span>
  );
}

/** How many of an agent's chats show before "Show more"; ones that want the user always show. */
const VISIBLE_CHAT_COUNT = 5;

function SidebarAgentRowsList({
  environmentId,
  snapshot,
  activeThreadKey,
  threads,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly snapshot: AgentsSnapshot;
  readonly activeThreadKey: string | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly closeMobileSidebar: () => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      {snapshot.agents.map((agent) => (
        <SidebarAgentRow
          key={agent.id}
          environmentId={environmentId}
          agent={agent}
          hasItemForUser={agentHasItemForUser(snapshot, agent.id)}
          canStartChats={agentsSupportChats(snapshot)}
          activeThreadKey={activeThreadKey}
          chats={agentChats(environmentId, agent, threads)}
          closeMobileSidebar={closeMobileSidebar}
        />
      ))}
    </ul>
  );
}

/** An agent's Home Chat with its other chats under it. */
function SidebarAgentRow({
  environmentId,
  agent,
  hasItemForUser,
  canStartChats,
  activeThreadKey,
  chats,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: AgentProfile;
  readonly hasItemForUser: boolean;
  readonly canStartChats: boolean;
  readonly activeThreadKey: string | null;
  readonly chats: AgentChats;
  readonly closeMobileSidebar: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { permitted, start } = useStartAgentChat(environmentId);
  const [showAll, setShowAll] = useState(false);
  const threadRef = scopeThreadRef(environmentId, agent.threadId);
  const isActive = activeThreadKey === scopedThreadKey(threadRef);
  const canStart = canStartChats && permitted;

  const isShown = (thread: EnvironmentThreadShell) =>
    showAll ||
    agentAttentionKind(thread) !== null ||
    activeThreadKey === scopedThreadKey(scopeThreadRef(environmentId, thread.id));
  const shown = [
    ...chats.active.filter((thread, index) => index < VISIBLE_CHAT_COUNT || isShown(thread)),
    ...chats.settled.filter(isShown),
  ];
  const hiddenCount = chats.active.length + chats.settled.length - shown.length;

  return (
    <li>
      <div
        className={cn(
          "group/agent-row relative flex items-center rounded-md transition-colors",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <button
          type="button"
          data-sidebar-agent-id={agent.id}
          onClick={() => {
            closeMobileSidebar();
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            });
          }}
          className={cn(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1.5 ps-2 text-left text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            canStart ? "pe-13" : "pe-7",
          )}
        >
          <AgentAvatar icon={agent.icon} size="xs" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">{agent.name}</span>
          <AgentStatusMark thread={chats.home} hasItemForUser={hasItemForUser} />
        </button>

        <div className="absolute end-1 flex items-center opacity-0 transition-opacity group-focus-within/agent-row:opacity-100 group-hover/agent-row:opacity-100">
          {canStart ? (
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`New chat with ${{ name: agent.name }}`}
              title={gt`New chat with ${{ name: agent.name }}`}
              onClick={() => {
                closeMobileSidebar();
                void start(agent, "side");
              }}
            >
              <SquarePenIcon className="size-3.5" />
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Agent options for ${{ name: agent.name }}`}
                />
              }
            >
              <MoreHorizontalIcon className="size-3.5" />
            </MenuTrigger>
            <MenuPopup align="end" side="bottom">
              {canStart ? (
                <>
                  <MenuItem
                    onClick={() => {
                      closeMobileSidebar();
                      void start(agent, "side");
                    }}
                  >
                    <SquarePenIcon />
                    <T>New chat</T>
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      closeMobileSidebar();
                      void start(agent, "home");
                    }}
                  >
                    <RotateCcwIcon />
                    <T>Start a fresh home chat</T>
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    onClick={() => {
                      closeMobileSidebar();
                      openAgentProfileDialog(environmentId, agent.id, "items");
                    }}
                  >
                    <ListChecksIcon />
                    <T>Items</T>
                  </MenuItem>
                </>
              ) : null}
              <MenuItem
                onClick={() => {
                  closeMobileSidebar();
                  openAgentProfileDialog(environmentId, agent.id, "soul");
                }}
              >
                <FileTextIcon />
                {gt`Edit ${{ file: SOUL_LABEL }}`}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  closeMobileSidebar();
                  openAgentProfileDialog(environmentId, agent.id, "memory");
                }}
              >
                <NotebookPenIcon />
                {gt`Edit ${{ file: MEMORY_LABEL }}`}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  closeMobileSidebar();
                  openAgentProfileDialog(environmentId, agent.id, "settings");
                }}
              >
                <Settings2Icon />
                <T>Settings & schedules</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </div>

      {shown.length > 0 || hiddenCount > 0 ? (
        <ul className="ms-4 flex flex-col gap-0.5 border-s border-sidebar-border/60 ps-1.5 pt-0.5">
          {shown.map((thread) => (
            <AgentChatRow
              key={thread.id}
              thread={thread}
              isActive={
                activeThreadKey === scopedThreadKey(scopeThreadRef(environmentId, thread.id))
              }
              closeMobileSidebar={closeMobileSidebar}
            />
          ))}
          {hiddenCount > 0 || showAll ? (
            <li>
              <button
                type="button"
                onClick={() => setShowAll((current) => !current)}
                className="w-full cursor-pointer rounded-md px-2 py-1 text-left text-2xs text-sidebar-muted-foreground transition-colors hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                {showAll ? gt`Show less` : gt`Show ${{ count: hiddenCount }} more`}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

/** One chat in an agent's list, with the thread menu on right-click. */
function AgentChatRow({
  thread,
  isActive,
  closeMobileSidebar,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly isActive: boolean;
  readonly closeMobileSidebar: () => void;
}) {
  const navigate = useNavigate();
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(thread.environmentId));
  const { openMenu } = useThreadActionMenu({ threadRef, projectCwd: null, canShareWithGuest });
  return (
    <li>
      <button
        type="button"
        data-sidebar-agent-chat={thread.id}
        onClick={() => {
          closeMobileSidebar();
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
        }}
        className={cn(
          "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : thread.settledOverride === "settled"
              ? "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
              : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        <AgentStatusMark thread={thread} />
      </button>
    </li>
  );
}

function SidebarAgentGroupsList({
  environmentId,
  groups,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly groups: ReadonlyArray<AgentGroup>;
  readonly closeMobileSidebar: () => void;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      {groups.map((group) => (
        <button
          key={group.id}
          type="button"
          data-sidebar-agent-group-id={group.id}
          onClick={() => {
            closeMobileSidebar();
            openAgentGroupDialog(environmentId, group.id);
          }}
          className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-sidebar-foreground/85 transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-sidebar-control-surface text-sidebar-muted-foreground">
            <UsersIcon className="size-3" />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
          <span className="shrink-0 text-2xs tabular-nums text-sidebar-muted-foreground">
            {group.memberIds.length}
          </span>
        </button>
      ))}
    </div>
  );
}

function SecondaryEnvironmentAgentsBlock({
  environmentId,
  activeThreadKey,
  threads,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadKey: string | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly closeMobileSidebar: () => void;
}) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const { snapshot } = useAgentsSnapshot(environmentId);
  const canCreateAgent = useAtomValue(serverEnvironment.createAgent.permissionAtom(environmentId));
  const canManageGroups = useAtomValue(
    serverEnvironment.upsertAgentGroup.permissionAtom(environmentId),
  );

  const loadError = snapshot.loadError ?? null;
  const needsYouCount = agentNeeds(environmentId, snapshot, threads).length;

  if (snapshot.agents.length === 0 && snapshot.groups.length === 0 && loadError === null) {
    return null;
  }

  return (
    <div className="mt-1.5 border-t border-sidebar-border/40 pt-1.5">
      <div className="flex items-center gap-1 px-2 py-0.5">
        <span className="min-w-0 flex-1 truncate text-2xs font-medium text-sidebar-muted-foreground">
          {environment?.label ?? environmentId}
        </span>
        {needsYouCount > 0 ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={gt`Needs you (${{ count: needsYouCount }})`}
            onClick={() => {
              closeMobileSidebar();
              openAgentNeedsYouDialog(environmentId);
            }}
          >
            <Badge size="sm" variant="warning">
              <BellRingIcon className="size-2.5" />
              {needsYouCount}
            </Badge>
          </Button>
        ) : null}
        <Menu>
          <MenuTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Add agent or group`}
              />
            }
          >
            <PlusIcon className="size-3" />
          </MenuTrigger>
          <MenuPopup align="end" side="bottom">
            <MenuItem
              disabled={!canCreateAgent || loadError !== null}
              onClick={() => {
                closeMobileSidebar();
                openCreateAgentDialog({ environmentId });
              }}
            >
              <BotIcon />
              <T>New agent</T>
            </MenuItem>
            <MenuItem
              disabled={!canManageGroups || loadError !== null || snapshot.agents.length < 2}
              onClick={() => {
                closeMobileSidebar();
                openAgentGroupDialog(environmentId, null);
              }}
            >
              <UsersIcon />
              <T>New group</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              onClick={() => {
                closeMobileSidebar();
                openAgentNeedsYouDialog(environmentId);
              }}
            >
              <BellRingIcon />
              <span>
                <T>Needs you</T>
              </span>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      {loadError !== null ? (
        <p className="mx-1 rounded-lg border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive">
          <T>Agents registry could not be loaded. Fix registry.json before creating agents.</T>
        </p>
      ) : null}

      {snapshot.agents.length > 0 ? (
        <SidebarAgentRowsList
          environmentId={environmentId}
          snapshot={snapshot}
          activeThreadKey={activeThreadKey}
          threads={threads}
          closeMobileSidebar={closeMobileSidebar}
        />
      ) : null}

      {snapshot.groups.length > 0 ? (
        <div className="mt-1 pt-0.5">
          <SidebarAgentGroupsList
            environmentId={environmentId}
            groups={snapshot.groups}
            closeMobileSidebar={closeMobileSidebar}
          />
        </div>
      ) : null}
    </div>
  );
}
