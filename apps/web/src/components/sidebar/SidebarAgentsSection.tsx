import { useAtomValue } from "@effect/atom-react";
import type { AgentGroup, AgentProfile, EnvironmentId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  BellRingIcon,
  BotIcon,
  ChevronDownIcon,
  FileTextIcon,
  MoreHorizontalIcon,
  NotebookPenIcon,
  PlusIcon,
  Settings2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import {
  agentAttentionKind,
  agentStatusTone,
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
} from "../../agents/useAgents";
import { useConnectedEnvironmentIds, useEnvironment } from "../../state/environments";
import { useVisibleThreadShells } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { cn } from "../../lib/utils";
import { AgentAvatar } from "../agents/AgentIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { useSidebarMobile } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";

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

  const [expanded, setExpanded] = useState(true);
  const [legacySummary, setLegacySummary] = useState(() =>
    isLegacyNoticeDismissed() ? null : readLegacyAgentRoomsSummary(),
  );

  if (environmentId === null) return null;

  const loadError = snapshot.loadError ?? null;
  const canCreate = canCreateAgent && loadError === null;
  const canCreateGroup = canManageGroups && loadError === null && snapshot.agents.length >= 2;

  const threadByKey = new Map<string, EnvironmentThreadShell>(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );

  const needsYouCount = snapshot.agents.reduce((count, agent) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, agent.threadId));
    return agentAttentionKind(threadByKey.get(key)) !== null ? count + 1 : count;
  }, 0);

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
              agents={snapshot.agents}
              activeThreadKey={activeThreadKey}
              threadByKey={threadByKey}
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
              threadByKey={threadByKey}
              closeMobileSidebar={closeMobileSidebar}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function SidebarAgentRowsList({
  environmentId,
  agents,
  activeThreadKey,
  threadByKey,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly agents: ReadonlyArray<AgentProfile>;
  readonly activeThreadKey: string | null;
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly closeMobileSidebar: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();

  return (
    <ul className="flex flex-col gap-0.5">
      {agents.map((agent) => {
        const threadRef = scopeThreadRef(environmentId, agent.threadId);
        const threadKey = scopedThreadKey(threadRef);
        const shell = threadByKey.get(threadKey);
        const tone = agentStatusTone(shell);
        const isActive = activeThreadKey === threadKey;

        return (
          <li
            key={agent.id}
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
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-1.5 ps-2 pe-7 text-left text-sm focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <AgentAvatar icon={agent.icon} size="xs" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium">{agent.name}</span>
              {tone === "working" ? (
                <Spinner size="xs" className="shrink-0" />
              ) : tone === "needs-you" ? (
                <span
                  aria-label={gt`Needs you`}
                  className="size-2 shrink-0 rounded-full bg-warning"
                />
              ) : null}
            </button>

            <div className="absolute end-1 flex items-center opacity-0 transition-opacity group-focus-within/agent-row:opacity-100 group-hover/agent-row:opacity-100">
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
          </li>
        );
      })}
    </ul>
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
  threadByKey,
  closeMobileSidebar,
}: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadKey: string | null;
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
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
  const needsYouCount = snapshot.agents.reduce((count, agent) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, agent.threadId));
    return agentAttentionKind(threadByKey.get(key)) !== null ? count + 1 : count;
  }, 0);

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
          agents={snapshot.agents}
          activeThreadKey={activeThreadKey}
          threadByKey={threadByKey}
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
