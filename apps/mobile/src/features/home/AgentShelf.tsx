import { useAtomValue } from "@effect/atom-react";
import {
  AGENT_ITEM_STATUS_LABELS,
  agentAttentionKind,
  agentChats,
  agentHasItemForUser,
  agentNeeds,
  agentsSupportChats,
  isUnusedAgentChat,
  parseGroupMentions,
  resolveDefaultAgentModelSelection,
  toggleMemberMention,
} from "@t3tools/client-runtime/state/agents";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGENT_ITEM_TITLE_MAX_LENGTH,
  AgentGroupPostId,
  type AgentChatKind,
  type AgentGroup,
  type AgentGroupDelivery,
  type AgentId,
  type AgentItem,
  type AgentMemoryTidyUp,
  type AgentProfile,
  type AgentPresetId,
  type EnvironmentId,
  type ThreadId,
  type AgentFilesSnapshot,
  type AgentIconId,
  type ProjectIconColor,
  isListedThreadLineage,
} from "@t3tools/contracts";
import { compareAgentItems, isAgentChat, isOpenAgentItem } from "@t3tools/shared/agentChats";
import {
  resolveProjectFolderDot,
  type ProjectFolderDot,
} from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { describeSchedule } from "../settings/scheduledTaskPresentation";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Alert, KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { projectIconColorClassNames } from "../../lib/projectIcon";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import {
  useEnvironmentServerConfig,
  useProjects,
  useVisibleThreadShells,
} from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment as server } from "../../state/server";
import { threadEnvironment, environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { FOLDER_DOT_CLASS_NAME } from "../threads/thread-list-v2-row-appearance";
import type { OpenThread } from "./HostPressurePill";

function Action({
  label,
  onPress,
  disabled,
  selected,
  danger,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  danger?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{ disabled, selected }}
      onPress={onPress}
      className="min-h-11 max-w-full justify-center px-2 active:opacity-50"
    >
      <Text
        className={
          disabled
            ? "text-foreground-muted"
            : danger
              ? "text-danger-foreground"
              : selected
                ? "font-t3-semibold text-foreground"
                : "text-foreground"
        }
      >
        {selected ? "✓ " : ""}
        {label}
      </Text>
    </Pressable>
  );
}
function Field({
  value,
  set,
  label,
  multi = false,
  disabled = false,
  maxLength,
}: {
  value: string;
  set: (s: string) => void;
  label: string;
  multi?: boolean;
  disabled?: boolean;
  maxLength?: number;
}) {
  return (
    <TextInput
      maxLength={maxLength}
      accessibilityLabel={label}
      placeholder={label}
      value={value}
      onChangeText={set}
      multiline={multi}
      editable={!disabled}
      className="min-h-12 rounded-xl border border-border p-3 text-base text-foreground"
    />
  );
}
function useOperation() {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  async function run<A, E>(task: () => Promise<AtomCommandResult<A, E>>, done: (a: A) => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    const report = (error: unknown) =>
      setError(error instanceof Error ? error.message : gt`Request failed`);
    await task()
      .then((result) => {
        if (result._tag === "Failure") report(squashAtomCommandFailure(result));
        else done(result.value);
      })
      .catch(report)
      .finally(() => {
        lock.current = false;
        setBusy(false);
      });
  }
  return { run, busy, notice: error ? <Text className="text-foreground">{error}</Text> : null };
}
type Context = { environmentId: EnvironmentId; open: (id: ThreadId) => void; back: () => void };
type Page =
  | { kind: "home" | "tools" | "create" | "newGroup" }
  | { kind: "profile"; id: AgentId }
  | { kind: "room"; id: AgentGroup["id"] };
const ICONS: Record<
  AgentIconId,
  { readonly symbol: AppSymbolName; readonly color: ProjectIconColor }
> = {
  bot: { symbol: "robot", color: "blue" },
  compass: { symbol: "safari", color: "sky" },
  "code-2": { symbol: "chevron.left.forwardslash.chevron.right", color: "violet" },
  wrench: { symbol: "wrench.and.screwdriver", color: "amber" },
  "book-open": { symbol: "book", color: "emerald" },
  "calendar-check": { symbol: "calendar", color: "rose" },
  brain: { symbol: "brain", color: "cyan" },
  terminal: { symbol: "terminal", color: "fuchsia" },
};

/** How many of an agent's chats show before "Show more"; ones that want the user always show. */
const VISIBLE_CHAT_COUNT = 3;
const LEFTOVER_CHAT = { symbol: "text.bubble", color: "gray" } as const;

function ShelfRow(props: {
  name: string;
  symbol: AppSymbolName;
  color: ProjectIconColor;
  dot?: ProjectFolderDot | null;
  detail?: string | undefined;
  selected?: boolean;
  sidebar: boolean;
  /** One of an agent's other chats: indented, without an icon. */
  nested?: boolean;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  /** Adds a compose button at the end of the row. */
  onCompose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const color = projectIconColorClassNames(props.color);
  const muted = props.sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const status =
    props.dot === "attention"
      ? gt`Needs you`
      : props.dot === "failed"
        ? gt`Failed`
        : props.dot === "unread"
          ? gt`Done`
          : props.dot === "working"
            ? gt`Working`
            : props.detail;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.name, status].filter(Boolean).join(", ")}
      accessibilityState={{ selected: props.selected === true }}
      onPress={props.onPress}
      onLongPress={props.onLongPress}
      className={cn(
        "flex-row items-center gap-3 rounded-xl active:opacity-60",
        props.nested ? "min-h-10" : "min-h-12",
        props.sidebar ? "mx-1 px-2" : "mx-3 px-2",
        props.nested && "pl-13",
        props.selected && "bg-subtle",
      )}
    >
      {props.nested ? null : (
        <View className={cn("size-8 items-center justify-center rounded-lg", color.background)}>
          <SymbolView
            name={props.symbol}
            size={17}
            tintColorClassName={color.tint}
            type="monochrome"
          />
        </View>
      )}
      <Text
        numberOfLines={1}
        className={cn(
          "min-w-0 flex-1",
          props.nested ? "text-sm" : "font-t3-medium text-base",
          props.sidebar ? "text-drawer-foreground" : "text-foreground",
        )}
      >
        {props.name}
      </Text>
      {status ? <Text className={cn("shrink-0 text-xs", muted)}>{status}</Text> : null}
      {props.dot ? (
        <View className={cn("size-2 rounded-full", FOLDER_DOT_CLASS_NAME[props.dot])} />
      ) : null}
      {props.onCompose ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`New chat with ${{ name: props.name }}`}
          onPress={props.onCompose}
          className="-mr-1 size-10 items-center justify-center active:opacity-60"
        >
          <SymbolView
            name="square.and.pencil"
            size={16}
            tintColorClassName={
              props.sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted"
            }
            type="monochrome"
          />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

/** The agents above the thread list. A disconnected environment keeps its saved agent chats. */
export function AgentShelves({
  environments,
  connectedEnvironmentIds,
  selectedEnvironmentId,
  ...shelf
}: {
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
  connectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  selectedEnvironmentId: EnvironmentId | null;
  pane: "screen" | "sidebar";
  selectedThreadKey: string | null;
  onOpenThread: OpenThread;
}) {
  const projects = useProjects();
  const shown = environments.filter(
    ({ environmentId }) =>
      (selectedEnvironmentId === null || environmentId === selectedEnvironmentId) &&
      (connectedEnvironmentIds.includes(environmentId) ||
        projects.some((p) => p.isAgents && p.environmentId === environmentId)),
  );
  return shown.map((env) => (
    <AgentShelf
      key={env.environmentId}
      environmentId={env.environmentId}
      label={shown.length > 1 ? env.label : ""}
      {...shelf}
    />
  ));
}

/** One environment's agents: tap one to open its chat. */
function AgentShelf({
  environmentId,
  label,
  pane,
  selectedThreadKey,
  onOpenThread,
}: {
  environmentId: EnvironmentId;
  label: string;
  pane: "screen" | "sidebar";
  selectedThreadKey: string | null;
  onOpenThread: OpenThread;
}) {
  const gt = useGT();
  const [page, set] = useState<Page | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [expandedAgents, setExpandedAgents] = useState<ReadonlySet<AgentId>>(new Set());
  const canStartChat = useAtomValue(server.startAgentChat.permissionAtom(environmentId));
  const startAgentChat = useAtomCommand(server.startAgentChat, { reportFailure: false });
  const starting = useRef(false);
  const query = useEnvironmentQuery(server.agentsLive({ environmentId, input: {} }));
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const agents = query.data?.agents ?? [];
  const groups = query.data?.groups ?? [];
  const profile = page?.kind === "profile" ? agents.find((a) => a.id === page.id) : undefined;
  const room = page?.kind === "room" ? groups.find((g) => g.id === page.id) : undefined;
  const pending = query.data ? agentNeeds(environmentId, query.data, threads) : [];
  const supportsChats = query.data !== null && agentsSupportChats(query.data);
  const agentsProject = projects.find((p) => p.environmentId === environmentId && p.isAgents);
  // The thread list leaves out every thread in the agents' project, so any the registry does not
  // name are listed here: all of them while it is offline or unreadable, and otherwise the chat a
  // removed agent left behind.
  const known = query.data && !query.data.loadError;
  const leftovers = threads.filter(
    (t) =>
      t.environmentId === environmentId &&
      t.projectId === agentsProject?.id &&
      t.archivedAt === null &&
      isListedThreadLineage(t.lineage) &&
      !agents.some((agent) => isAgentChat(agent, t)),
  );
  const rows = agents.map((agent) => ({ agent, chats: agentChats(environmentId, agent, threads) }));
  // Folder dots do not count a plan waiting for approval; an agent's row has to.
  const dotOf = (shells: ReadonlyArray<EnvironmentThreadShell>) =>
    shells.some((t) => agentAttentionKind(t) === "plan")
      ? "attention"
      : resolveProjectFolderDot(shells);
  const homeDotOf = (agentId: AgentId, home: EnvironmentThreadShell | undefined) =>
    query.data && agentHasItemForUser(query.data, agentId)
      ? "attention"
      : dotOf(home ? [home] : []);
  /** As on web, only where nothing more pressing shows. */
  const waitingOf = (thread: EnvironmentThreadShell | undefined) =>
    thread && resolveThreadListRowStatus(thread) === "waiting"
      ? gt({ context: "thread status" })`Waiting`
      : undefined;
  const isSelected = (threadId: ThreadId) =>
    selectedThreadKey === scopedThreadKey(environmentId, threadId);
  const collapsedDot = !collapsed
    ? null
    : pending.length > 0
      ? "attention"
      : dotOf([
          ...rows.flatMap(({ chats }) => [
            ...(chats.home ? [chats.home] : []),
            ...chats.active,
            ...chats.settled,
          ]),
          ...leftovers,
        ]);
  const back = () => set({ kind: "home" });
  const open = (threadId: ThreadId) => {
    set(null);
    onOpenThread({ environmentId, threadId });
  };
  const startChat = async (agent: AgentProfile, kind: AgentChatKind) => {
    const unused =
      kind === "side"
        ? agentChats(environmentId, agent, threads).active.find(isUnusedAgentChat)
        : undefined;
    if (unused) return open(unused.id);
    if (starting.current) return;
    starting.current = true;
    const result = await startAgentChat({ environmentId, input: { agentId: agent.id, kind } });
    starting.current = false;
    if (result._tag === "Success") return open(result.value.threadId);
    const error = squashAtomCommandFailure(result);
    Alert.alert(
      gt`Could not open a new chat`,
      error instanceof Error ? error.message : gt`Request failed`,
    );
  };
  const ctx = { environmentId, back, open };
  const sidebar = pane === "sidebar";
  const muted = sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const pages: Record<string, Page> = {
    create: { kind: "create" },
    group: { kind: "newGroup" },
    manage: { kind: "home" },
    tools: { kind: "tools" },
  };
  return (
    <View className="pb-2">
      <View className={cn("flex-row items-center", sidebar ? "pl-3 pr-1" : "pl-5 pr-3")}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          onPress={() => setCollapsed(!collapsed)}
          className="min-h-10 flex-1 flex-row items-center gap-2 active:opacity-60"
        >
          <Text numberOfLines={1} className={cn("shrink font-t3-medium text-sm", muted)}>
            {[gt`Agents`, label].filter(Boolean).join(" · ")}
          </Text>
          <SymbolView
            name="chevron.down"
            size={11}
            tintColorClassName={mutedTint}
            type="monochrome"
            style={{ transform: [{ rotate: collapsed ? "-90deg" : "0deg" }] }}
          />
          {collapsedDot ? (
            <View className={cn("size-1.5 rounded-full", FOLDER_DOT_CLASS_NAME[collapsedDot])} />
          ) : null}
        </Pressable>
        <Menu
          accessibilityRole="button"
          accessibilityLabel={gt`Manage agents`}
          actions={[
            { id: "create", title: gt`New agent`, image: "plus" },
            {
              id: "group",
              title: gt`New group`,
              image: "person.2",
              attributes: { disabled: !agents.length },
            },
            { id: "manage", title: gt`Manage agents`, image: "gearshape" },
            { id: "tools", title: "MCP", image: "cable.connector" },
          ]}
          onPressAction={({ nativeEvent }) => set(pages[nativeEvent.event] ?? null)}
        >
          <View className="size-10 items-center justify-center">
            <SymbolView
              name="ellipsis"
              size={16}
              tintColorClassName={mutedTint}
              type="monochrome"
            />
          </View>
        </Menu>
      </View>
      {collapsed ? null : (
        <>
          {rows.map(({ agent, chats }) => {
            const showAll = expandedAgents.has(agent.id);
            const isShown = (thread: EnvironmentThreadShell) =>
              showAll || agentAttentionKind(thread) !== null || isSelected(thread.id);
            const shown = [
              ...chats.active.filter((t, index) => index < VISIBLE_CHAT_COUNT || isShown(t)),
              ...chats.settled.filter(isShown),
            ];
            const hiddenCount = chats.active.length + chats.settled.length - shown.length;
            return (
              <View key={agent.id}>
                <ShelfRow
                  name={agent.name}
                  {...ICONS[agent.icon]}
                  dot={homeDotOf(agent.id, chats.home)}
                  detail={waitingOf(chats.home)}
                  selected={isSelected(agent.threadId)}
                  sidebar={sidebar}
                  onPress={() => open(agent.threadId)}
                  onLongPress={() => set({ kind: "profile", id: agent.id })}
                  onCompose={
                    supportsChats && canStartChat ? () => void startChat(agent, "side") : undefined
                  }
                />
                {shown.map((thread) => (
                  <ShelfRow
                    key={thread.id}
                    nested
                    name={thread.title}
                    {...LEFTOVER_CHAT}
                    dot={dotOf([thread])}
                    detail={waitingOf(thread)}
                    selected={isSelected(thread.id)}
                    sidebar={sidebar}
                    onPress={() => open(thread.id)}
                  />
                ))}
                {hiddenCount > 0 || showAll ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      setExpandedAgents((current) => {
                        const next = new Set(current);
                        if (!next.delete(agent.id)) next.add(agent.id);
                        return next;
                      })
                    }
                    className={cn(
                      "min-h-10 justify-center pl-13 active:opacity-60",
                      sidebar ? "mx-1" : "mx-3",
                    )}
                  >
                    <Text className={cn("text-xs", muted)}>
                      {showAll ? gt`Show less` : gt`Show ${{ count: hiddenCount }} more`}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
          {leftovers.map((thread) => (
            <ShelfRow
              key={thread.id}
              name={thread.title}
              {...(known ? LEFTOVER_CHAT : ICONS.bot)}
              dot={dotOf([thread])}
              detail={waitingOf(thread)}
              selected={isSelected(thread.id)}
              sidebar={sidebar}
              onPress={() => open(thread.id)}
            />
          ))}
          {groups.map((group) => (
            <ShelfRow
              key={group.id}
              name={group.name}
              symbol="person.2"
              color="gray"
              detail={String(group.memberIds.length)}
              sidebar={sidebar}
              onPress={() => set({ kind: "room", id: group.id })}
            />
          ))}
          {query.data && !query.data.loadError && rows.length + leftovers.length === 0 ? (
            <ShelfRow
              name={gt`New agent`}
              symbol="plus"
              color="gray"
              sidebar={sidebar}
              onPress={() => set({ kind: "create" })}
            />
          ) : null}
        </>
      )}
      {page ? (
        <Modal animationType="slide" onRequestClose={() => set(null)}>
          <SafeAreaProvider style={{ flex: 1 }}>
            <View className="flex-1 bg-screen">
              <SafeAreaView style={{ flex: 1 }}>
                <KeyboardAvoidingView behavior="padding" className="flex-1">
                  <View className="flex-row items-center justify-between px-3">
                    <Action
                      label={page.kind === "home" || page.kind === "tools" ? gt`Done` : gt`Back`}
                      onPress={() =>
                        page.kind === "home" || page.kind === "tools" ? set(null) : back()
                      }
                    />
                    <Text
                      className="flex-1 text-right font-t3-semibold text-foreground"
                      numberOfLines={1}
                    >
                      {room?.name ?? profile?.name ?? (page.kind === "tools" ? "MCP" : gt`Agents`)}
                    </Text>
                  </View>
                  <ScrollView
                    key={page.kind}
                    keyboardShouldPersistTaps="handled"
                    contentContainerStyle={{ padding: 18, gap: 12 }}
                  >
                    {page.kind === "tools" ? (
                      <Tools environmentId={environmentId} />
                    ) : query.error || query.data?.loadError ? (
                      <>
                        <Text>{query.error ?? query.data?.loadError}</Text>
                        <Action label={gt`Retry`} onPress={query.refresh} />
                      </>
                    ) : !query.data ? (
                      <Text>{gt`Loading…`}</Text>
                    ) : page.kind === "home" ? (
                      <>
                        <Text className="font-t3-semibold">
                          {gt`Needs you`} · {pending.length}
                        </Text>
                        {pending.map((need) =>
                          need.type === "item" ? (
                            <Action
                              key={need.agent.id + ":" + need.item.number}
                              label={[need.agent.name, need.item.title, need.item.note]
                                .filter(Boolean)
                                .join(" · ")}
                              onPress={() => open(need.threadId)}
                            />
                          ) : (
                            <Action
                              key={need.thread.id}
                              label={
                                (need.thread.id === need.agent.threadId
                                  ? need.agent.name
                                  : need.agent.name + " · " + need.thread.title) +
                                " · " +
                                {
                                  approval: gt`Approval needed`,
                                  question: gt`Question waiting`,
                                  plan: gt`Plan ready`,
                                  error: gt`Failed`,
                                }[need.kind]
                              }
                              onPress={() => open(need.thread.id)}
                            />
                          ),
                        )}
                        <View className="flex-row flex-wrap">
                          <Action label={gt`New agent`} onPress={() => set({ kind: "create" })} />
                          <Action
                            label={gt`New group`}
                            disabled={!agents.length}
                            onPress={() => set({ kind: "newGroup" })}
                          />
                        </View>
                        {groups.map((g) => (
                          <Action
                            key={g.id}
                            label={g.name + " · " + g.memberIds.length}
                            onPress={() => set({ kind: "room", id: g.id })}
                          />
                        ))}
                        {agents.map((a) => (
                          <View className="flex-row items-center border-t border-border" key={a.id}>
                            <View className="flex-1">
                              <Action
                                label={a.name + "  @" + a.handle}
                                onPress={() => open(a.threadId)}
                              />
                            </View>
                            <Action
                              label={gt`Profile`}
                              onPress={() => set({ kind: "profile", id: a.id })}
                            />
                          </View>
                        ))}
                      </>
                    ) : page.kind === "create" ? (
                      <Create {...ctx} />
                    ) : profile ? (
                      <Profile
                        {...ctx}
                        agent={profile}
                        chatIds={
                          new Set([
                            profile.threadId,
                            ...threads
                              .filter(
                                (t) => t.environmentId === environmentId && isAgentChat(profile, t),
                              )
                              .map((t) => t.id),
                          ])
                        }
                        items={(query.data.items ?? []).filter((i) => i.agentId === profile.id)}
                        tidyUp={query.data.tidyUps?.find((t) => t.agentId === profile.id)}
                        supportsChats={supportsChats}
                        startChat={
                          supportsChats && canStartChat
                            ? (kind) => void startChat(profile, kind)
                            : undefined
                        }
                      />
                    ) : room ? (
                      <Room {...ctx} agents={agents} group={room} />
                    ) : page.kind === "newGroup" ? (
                      <GroupEditor
                        {...ctx}
                        agents={agents}
                        saved={(g) => set({ kind: "room", id: g.id })}
                      />
                    ) : (
                      <Text>{gt`No longer available`}</Text>
                    )}
                  </ScrollView>
                </KeyboardAvoidingView>
              </SafeAreaView>
            </View>
          </SafeAreaProvider>
        </Modal>
      ) : null}
    </View>
  );
}

function Tools({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const q = useEnvironmentQuery(server.agentMcpServers({ environmentId, input: {} }));
  const labels = {
    starting: gt`Connecting…`,
    ready: gt`Connected`,
    auth: gt`Sign in`,
    failed: gt`Connection failed`,
    timeout: gt`Connection timed out`,
    disconnected: gt`Connection lost`,
    retrying: gt`Retrying…`,
    cancelled: gt`Cancelled`,
  };
  return (
    <>
      <Action label={gt`Refresh`} disabled={q.isPending} onPress={q.refresh} />
      {q.error ? <Text>{q.error}</Text> : null}
      {q.data?.servers.length === 0 ? <Text>{gt`No servers found`}</Text> : null}
      {q.data?.servers.map((s) => (
        <View key={JSON.stringify([s.name, s.sources])}>
          <Text className="font-t3-semibold">{s.name}</Text>
          <Text>{s.codexHealth ? labels[s.codexHealth.state] : gt`Unknown`}</Text>
          {s.codexHealth?.lastSuccess !== undefined ? (
            <Text>
              {gt`Last connected`} · {new Date(s.codexHealth.lastSuccess).toLocaleString()}
            </Text>
          ) : null}
        </View>
      ))}
    </>
  );
}

function Create({ environmentId, open }: Context) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(environmentId);
  const modelSelection =
    config && resolveDefaultAgentModelSelection(config.providers, config.settings);
  const [name, setName] = useState("");
  const [presetId, choose] = useState<AgentPresetId | null>(null);
  const refresh = useAtomCommand(server.refreshProviders);
  const create = useAtomCommand(server.createAgent);
  const allowed = useAtomValue(server.createAgent.permissionAtom(environmentId));
  const op = useOperation();
  const presets: [AgentPresetId | null, string][] = [
    [null, gt`Blank`],
    ["research-analyst", gt`Research analyst`],
    ["code-reviewer", gt`Code reviewer`],
    ["repo-maintainer", gt`Repo maintainer`],
    ["study-notes", gt`Study notes`],
    ["daily-chief", gt`Daily chief`],
  ];
  return (
    <>
      <View className="flex-row flex-wrap">
        {presets.map(([id, label]) => (
          <Action
            key={id ?? "blank"}
            label={label}
            selected={presetId === id}
            onPress={() => {
              choose(id);
              setName(id ? label : "");
            }}
          />
        ))}
      </View>
      <Field label={gt`Name`} value={name} set={setName} />
      <Text>{modelSelection?.model ?? gt`Choose a default model in Settings`}</Text>
      {!modelSelection && (
        <Action
          label={gt`Refresh`}
          disabled={op.busy || !allowed}
          onPress={() =>
            op.run(
              () => refresh({ environmentId, input: { refreshModels: true } }),
              () => {},
            )
          }
        />
      )}
      {op.notice}
      <Action
        label={gt`Create`}
        disabled={!allowed || !name.trim() || !modelSelection || op.busy}
        onPress={() =>
          modelSelection &&
          op.run(
            () =>
              create({
                environmentId,
                input: {
                  name: name.trim(),
                  presetId,
                  modelSelection,
                  runtimeMode: config?.settings.defaultRuntimeMode,
                },
              }),
            (r) => open(r.agent.threadId),
          )
        }
      />
    </>
  );
}

function BoundTasks({
  environmentId,
  chatIds,
}: {
  environmentId: EnvironmentId;
  chatIds: ReadonlySet<ThreadId>;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const query = useEnvironmentQuery(server.scheduledTasksLive({ environmentId, input: {} }));
  const tasks =
    query.data?.tasks.filter((task) => task.threadId !== null && chatIds.has(task.threadId)) ?? [];
  return (
    <View className="gap-2 border-t border-border py-3">
      <Text className="font-t3-semibold">{gt`Scheduled tasks`}</Text>
      {query.error ? (
        <>
          <Text>{query.error}</Text>
          <Action label={gt`Retry`} onPress={query.refresh} />
        </>
      ) : !query.data ? (
        <Text>{gt`Loading…`}</Text>
      ) : tasks.length === 0 ? (
        <Text className="text-foreground-muted">{gt`No scheduled tasks for this agent.`}</Text>
      ) : (
        tasks.map((task) => (
          <View key={task.id} className="gap-1">
            <Text>{task.title}</Text>
            <Text className="text-sm text-foreground-muted">
              {describeSchedule(task, query.data?.timeZone, m, locale)} ·{" "}
              {task.enabled ? gt`Active` : gt`Paused`}
            </Text>
            {task.enabled && task.nextRunAt ? (
              <Text className="text-sm text-foreground-muted">{gt`Next run: ${{ time: new Date(task.nextRunAt).toLocaleString() }}`}</Text>
            ) : null}
          </View>
        ))
      )}
    </View>
  );
}

/** What the agent owes the user. The agent keeps these up to date; the user can add and close them. */
function Items({
  environmentId,
  agent,
  chatIds,
  items,
  open,
}: Pick<Context, "environmentId" | "open"> & {
  agent: AgentProfile;
  chatIds: ReadonlySet<ThreadId>;
  items: ReadonlyArray<AgentItem>;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(server.saveAgentItem, { reportFailure: false });
  const canSave = useAtomValue(server.saveAgentItem.permissionAtom(environmentId));
  const op = useOperation();
  const [title, setTitle] = useState("");
  const close = (number: number, status: "done" | "canceled" | "planned") =>
    void op.run(
      () => save({ environmentId, input: { agentId: agent.id, number, status } }),
      () => {},
    );
  return (
    <View className="gap-2 border-t border-border py-3">
      <Text className="font-t3-semibold">{gt`Items`}</Text>
      {canSave ? (
        <>
          <Field
            label={gt`Add something for this agent to follow`}
            value={title}
            set={setTitle}
            maxLength={AGENT_ITEM_TITLE_MAX_LENGTH}
          />
          <View className="-ml-2 flex-row">
            <Action
              label={gt`Add`}
              disabled={op.busy || !title.trim()}
              onPress={() =>
                void op.run(
                  () => save({ environmentId, input: { agentId: agent.id, title: title.trim() } }),
                  () => setTitle(""),
                )
              }
            />
          </View>
        </>
      ) : null}
      {items.length === 0 ? (
        <Text className="text-foreground-muted">{gt`Nothing to follow yet.`}</Text>
      ) : null}
      {[...items].sort(compareAgentItems).map((item) => {
        // The chat it came from may be archived by now.
        const threadId =
          item.threadId === null || chatIds.has(item.threadId) ? item.threadId : agent.threadId;
        return (
          <View key={item.number} className="gap-1">
            <Text className={isOpenAgentItem(item) ? "" : "text-foreground-muted"}>
              {item.title}
            </Text>
            <Text className="text-sm text-foreground-muted">
              {[m(AGENT_ITEM_STATUS_LABELS[item.status]), item.note].filter(Boolean).join(" · ")}
            </Text>
            {isOpenAgentItem(item) && item.description ? (
              <Text className="text-sm text-foreground-muted">{item.description}</Text>
            ) : null}
            {isOpenAgentItem(item) && item.doneMeans ? (
              <Text className="text-sm text-foreground-muted">
                {gt`Done when: ${{ condition: item.doneMeans }}`}
              </Text>
            ) : null}
            <View className="-ml-2 flex-row flex-wrap">
              {threadId ? <Action label={gt`Open chat`} onPress={() => open(threadId)} /> : null}
              {!canSave ? null : isOpenAgentItem(item) ? (
                <>
                  <Action
                    label={gt`Mark done`}
                    disabled={op.busy}
                    onPress={() => close(item.number, "done")}
                  />
                  <Action
                    label={gt`Drop it`}
                    disabled={op.busy}
                    onPress={() => close(item.number, "canceled")}
                  />
                </>
              ) : (
                <Action
                  label={gt`Reopen`}
                  disabled={op.busy}
                  onPress={() => close(item.number, "planned")}
                />
              )}
            </View>
          </View>
        );
      })}
      {op.notice}
    </View>
  );
}

function MemoryTidyUp({
  environmentId,
  agent,
  tidyUp,
}: {
  environmentId: EnvironmentId;
  agent: AgentProfile;
  tidyUp: AgentMemoryTidyUp | undefined;
}) {
  const gt = useGT();
  const last = tidyUp?.last ?? null;
  const failure = tidyUp?.failure ?? null;
  const update = useAtomCommand(server.updateAgent, { reportFailure: false });
  const tidy = useAtomCommand(server.tidyAgentMemory, { reportFailure: false });
  const canUpdate = useAtomValue(server.updateAgent.permissionAtom(environmentId));
  const canTidy = useAtomValue(server.tidyAgentMemory.permissionAtom(environmentId));
  const op = useOperation();
  const [nothing, setNothing] = useState(false);
  const readFiles = useAtomCommand(server.readAgentFiles, { reportFailure: false });
  const canRead = useAtomValue(server.readAgentFiles.permissionAtom(environmentId));
  const [lines, setLines] = useState<AgentFilesSnapshot["tidied"]>(null);
  const agentId = agent.id;
  const run = (action: "run" | "undo") => {
    setNothing(false);
    void op.run(
      () => tidy({ environmentId, input: { agentId, action } }),
      (result) => setNothing(action === "run" && result.changedLines === 0),
    );
  };
  const schedules = [
    ["nightly", gt`Nightly`],
    ["weekly", gt`Weekly`],
    ["off", gt({ context: "setting" })`Off`],
  ] as const;
  return (
    <View className="gap-2 border-t border-border py-3">
      <Text className="font-t3-semibold">{gt`Memory tidy-up`}</Text>
      <Text className="text-sm text-foreground-muted">{gt`Moves outdated dated notes out of MEMORY.md into this agent's memory folder so every chat starts with less. Your rules and preferences stay. Uses the text generation model.`}</Text>
      <View className="-ml-2 flex-row flex-wrap">
        {schedules.map(([value, label]) => (
          <Action
            key={value}
            label={label}
            selected={(agent.memoryTidyUp ?? "nightly") === value}
            disabled={!canUpdate || op.busy}
            onPress={() =>
              void op.run(
                () => update({ environmentId, input: { agentId, memoryTidyUp: value } }),
                () => {},
              )
            }
          />
        ))}
      </View>
      {failure ? (
        <Text className="text-sm text-danger-foreground">
          {failure.turnedOff
            ? gt`Turned off after repeated failures: ${{ error: failure.message }}`
            : gt`The last overnight tidy-up failed: ${{ error: failure.message }}`}
        </Text>
      ) : null}
      {last && last.movedLines > 0 ? (
        <>
          <Text className="text-sm">
            {[
              gt`Last tidy-up: ${{ time: new Date(last.finishedAt).toLocaleString() }}`,
              last.undone ? gt`Undone` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          {lines?.id === last.id ? (
            <Text className="text-sm text-foreground-muted">{lines.lines.join("\n")}</Text>
          ) : canRead ? (
            <View className="-ml-2 flex-row">
              <Action
                label={gt`Show moved lines` + ` · ${last.movedLines}`}
                disabled={op.busy}
                onPress={() =>
                  void op.run(
                    () => readFiles({ environmentId, input: { agentId } }),
                    (files) => setLines(files.tidied),
                  )
                }
              />
            </View>
          ) : null}
        </>
      ) : null}
      <View className="-ml-2 flex-row flex-wrap">
        <Action label={gt`Tidy now`} disabled={!canTidy || op.busy} onPress={() => run("run")} />
        {last && last.movedLines > 0 && !last.undone ? (
          <Action
            label={gt`Undo last tidy-up`}
            disabled={!canTidy || op.busy}
            onPress={() => run("undo")}
          />
        ) : null}
      </View>
      {nothing ? (
        <Text className="text-foreground-muted">{gt`Nothing to tidy right now.`}</Text>
      ) : null}
      {op.notice}
    </View>
  );
}

function Profile({
  environmentId,
  agent,
  back,
  open,
  chatIds,
  items,
  tidyUp,
  supportsChats,
  startChat,
}: Context & {
  agent: AgentProfile;
  chatIds: ReadonlySet<ThreadId>;
  items: ReadonlyArray<AgentItem>;
  tidyUp: AgentMemoryTidyUp | undefined;
  supportsChats: boolean;
  startChat: ((kind: AgentChatKind) => void) | undefined;
}) {
  const gt = useGT();
  const agentId = agent.id;
  const remove = useAtomCommand(server.deleteAgent, { reportFailure: false });
  const canRemove = useAtomValue(server.deleteAgent.permissionAtom(environmentId));
  const [confirming, confirm] = useState(false);
  const [archive, setArchive] = useState(true);
  const [erase, setErase] = useState(false);
  const fileNames = { soul: "SOUL.md", memory: "MEMORY.md" } as const;
  const [name, setName] = useState(agent.name);
  const [bio, setBio] = useState(agent.bio);
  const [doc, setDoc] = useState<{
    key: "soul" | "memory";
    files: AgentFilesSnapshot;
    text: string;
  } | null>(null);
  const read = useAtomCommand(server.readAgentFiles),
    write = useAtomCommand(server.writeAgentFile),
    update = useAtomCommand(server.updateAgent);
  const canWrite = useAtomValue(server.writeAgentFile.permissionAtom(environmentId));
  const canUpdate = useAtomValue(server.updateAgent.permissionAtom(environmentId));
  const op = useOperation();
  return (
    <>
      <Field label={gt`Name`} value={name} set={setName} />
      <Field label={gt`Bio`} value={bio} set={setBio} multi />
      <Action
        label={gt`Save profile`}
        disabled={!canUpdate || op.busy || !!doc || !name.trim()}
        onPress={() =>
          op.run(() => update({ environmentId, input: { agentId, name: name.trim(), bio } }), back)
        }
      />
      {(["soul", "memory"] as const).map((key) => (
        <Action
          key={key}
          label={fileNames[key]}
          disabled={op.busy || !!doc}
          onPress={() =>
            op.run(
              () => read({ environmentId, input: { agentId } }),
              (files) => setDoc({ files, key, text: files[key].content }),
            )
          }
        />
      ))}
      {doc ? (
        <>
          <Field
            label={doc.key}
            multi
            disabled={!canWrite || op.busy}
            value={doc.text}
            set={(text) => setDoc({ ...doc, text })}
          />
          <Action
            label={gt`Save`}
            disabled={!canWrite || op.busy}
            onPress={() =>
              op.run(
                () =>
                  write({
                    environmentId,
                    input: {
                      agentId,
                      fileName: fileNames[doc.key],
                      content: doc.text,
                      expectedContent: doc.files[doc.key].content,
                    },
                  }),
                () => setDoc(null),
              )
            }
          />
          <Action label={gt`Cancel`} onPress={() => setDoc(null)} />
        </>
      ) : null}
      {doc ? null : (
        <>
          {startChat ? (
            <View className="-ml-2 flex-row flex-wrap border-t border-border">
              <Action label={gt`New chat`} onPress={() => startChat("side")} />
              <Action label={gt`Start a fresh home chat`} onPress={() => startChat("home")} />
            </View>
          ) : null}
          {supportsChats ? (
            <>
              <Items
                environmentId={environmentId}
                agent={agent}
                chatIds={chatIds}
                items={items}
                open={open}
              />
              <MemoryTidyUp environmentId={environmentId} agent={agent} tidyUp={tidyUp} />
            </>
          ) : null}
        </>
      )}
      <BoundTasks environmentId={environmentId} chatIds={chatIds} />
      {canRemove && !doc ? (
        confirming ? (
          <View className="gap-2 border-t border-border py-2">
            <Text>{gt`Remove ${{ name: agent.name }} from the agent list and its groups?`}</Text>
            <Action
              label={supportsChats ? gt`Archive all of its chats` : gt`Archive home chat`}
              selected={archive}
              disabled={op.busy || (canWrite && erase)}
              onPress={() => setArchive(!archive)}
            />
            {canWrite ? (
              <Action
                label={gt`Also delete the agent folder and all its files`}
                selected={erase}
                disabled={op.busy}
                onPress={() => {
                  if (!erase) setArchive(true);
                  setErase(!erase);
                }}
              />
            ) : null}
            {canWrite && erase ? (
              <Text className="text-danger-foreground">{gt`This permanently deletes ${{ folder: agent.folderPath }}, including SOUL.md and MEMORY.md.`}</Text>
            ) : null}
            <View className="flex-row flex-wrap">
              <Action
                label={gt`Cancel`}
                disabled={op.busy}
                onPress={() => {
                  confirm(false);
                  setErase(false);
                  setArchive(true);
                }}
              />
              <Action
                danger
                label={canWrite && erase ? gt`Remove and delete files` : gt`Confirm removal`}
                disabled={op.busy}
                onPress={() =>
                  op.run(
                    () =>
                      remove({
                        environmentId,
                        input: {
                          agentId,
                          archiveThread: archive || (canWrite && erase),
                          deleteFolder: canWrite && erase,
                        },
                      }),
                    back,
                  )
                }
              />
            </View>
          </View>
        ) : (
          <Action
            danger
            label={gt`Remove agent`}
            disabled={op.busy}
            onPress={() => confirm(true)}
          />
        )
      ) : null}
      {op.notice}
    </>
  );
}
type GroupProps = Context & { agents: readonly AgentProfile[] };
function GroupEditor({
  environmentId,
  back,
  agents,
  group,
  saved,
}: GroupProps & { group?: AgentGroup; saved: (g: AgentGroup) => void }) {
  const gt = useGT();
  const [name, setName] = useState(group?.name ?? "");
  const [ids, setIds] = useState<readonly AgentId[]>(group?.memberIds ?? []);
  const save = useAtomCommand(server.upsertAgentGroup);
  const remove = useAtomCommand(server.deleteAgentGroup, { reportFailure: false });
  const canRemove = useAtomValue(server.deleteAgentGroup.permissionAtom(environmentId));
  const [confirming, confirm] = useState(false);
  const allowed = useAtomValue(server.upsertAgentGroup.permissionAtom(environmentId));
  const op = useOperation();
  return (
    <>
      <Field label={gt`Group name`} value={name} set={setName} />
      {agents.map((a) => (
        <Action
          key={a.id}
          label={a.name}
          selected={ids.includes(a.id)}
          onPress={() =>
            setIds(ids.includes(a.id) ? ids.filter((id) => id !== a.id) : [...ids, a.id])
          }
        />
      ))}
      {op.notice}
      <Action
        label={gt`Save`}
        disabled={op.busy || !allowed || !name.trim() || !ids.length}
        onPress={() =>
          op.run(
            () =>
              save({
                environmentId,
                input: {
                  name: name.trim(),
                  memberIds: ids,
                  ...(group
                    ? { id: group.id, expectedName: group.name, expectedMemberIds: group.memberIds }
                    : {}),
                },
              }),
            (r) => saved(r.group),
          )
        }
      />
      {group && canRemove ? (
        confirming ? (
          <>
            <Text>{gt`Delete “${{ name: group.name }}” and its chat history? The agents and their own chats will remain.`}</Text>
            <View className="flex-row">
              <Action label={gt`Keep group`} disabled={op.busy} onPress={() => confirm(false)} />
              <Action
                danger
                label={gt`Confirm delete`}
                disabled={op.busy}
                onPress={() =>
                  op.run(() => remove({ environmentId, input: { groupId: group.id } }), back)
                }
              />
            </View>
          </>
        ) : (
          <Action
            danger
            label={gt`Delete group`}
            disabled={op.busy}
            onPress={() => confirm(true)}
          />
        )
      ) : null}
    </>
  );
}
type Quote = { replyToPostId: AgentGroupPostId; quotedText: string; quotedAuthor: string };
function Room(props: GroupProps & { group: AgentGroup }) {
  const gt = useGT();
  const { group, environmentId, agents, open } = props;
  const [editing, edit] = useState<AgentGroup | null>(null);
  const [text, setText] = useState("");
  const [count, more] = useState(8);
  const [quote, setQuote] = useState<Quote | null>(null);
  const pending = useRef<{ key: string; id: AgentGroupPostId } | null>(null);
  const send = useAtomCommand(server.postAgentGroupMessage);
  const allowed = useAtomValue(server.postAgentGroupMessage.permissionAtom(environmentId));
  const op = useOperation();
  const members = agents.filter((a) => group.memberIds.includes(a.id));
  const parsed = parseGroupMentions(text, members);
  const broadcast = !parsed.mentionedMembers.length;
  const targets = broadcast ? members : parsed.mentionedMembers;
  function submit() {
    const input = {
      groupId: group.id,
      text: parsed.strippedBody,
      targetAgentIds: targets.map((a) => a.id),
      broadcast,
      ...quote,
    };
    const key = JSON.stringify(input);
    const clientPostId =
      pending.current?.key === key
        ? pending.current.id
        : AgentGroupPostId.make("group-post:" + uuidv4());
    pending.current = { key, id: clientPostId };
    void op.run(
      () => send({ environmentId, input: { ...input, clientPostId } }),
      () => {
        pending.current = null;
        setText("");
        setQuote(null);
      },
    );
  }
  if (editing)
    return (
      <>
        <GroupEditor {...props} group={editing} saved={() => edit(null)} />
        <Action label={gt`Cancel`} onPress={() => edit(null)} />
      </>
    );
  return (
    <>
      <Action label={gt`Edit group`} disabled={op.busy} onPress={() => edit(group)} />
      {group.posts.length > count ? (
        <Action label={gt`Show more`} onPress={() => more(count + 8)} />
      ) : null}
      {group.posts.slice(-count).map((post) => (
        <View className="gap-2 border-t border-border py-3" key={post.id}>
          {post.quotedText ? (
            <Text numberOfLines={3} className="text-foreground-muted">
              {post.quotedAuthor} · {post.quotedText}
            </Text>
          ) : null}
          <Text selectable className="font-t3-semibold">
            {post.text}
          </Text>
          {post.deliveries.map((d) => (
            <Reply
              key={d.agentId}
              delivery={d}
              environmentId={environmentId}
              open={open}
              quote={(reply) =>
                setQuote({
                  replyToPostId: post.id,
                  quotedText: reply,
                  quotedAuthor: "@" + d.agentHandle,
                })
              }
              disabled={op.busy || !members.some((m) => m.id === d.agentId)}
            />
          ))}
        </View>
      ))}
      <View className="flex-row flex-wrap">
        {members.map((m) => (
          <Action
            key={m.id}
            label={"@" + m.handle}
            disabled={op.busy}
            selected={parsed.mentionedMembers.includes(m)}
            onPress={() => setText(toggleMemberMention(text, m.handle))}
          />
        ))}
      </View>
      {quote ? (
        <>
          <Text numberOfLines={3}>
            {quote.quotedAuthor} · {quote.quotedText}
          </Text>
          <Action label={gt`Cancel`} disabled={op.busy} onPress={() => setQuote(null)} />
        </>
      ) : null}
      <Field multi label={gt`Message`} value={text} set={setText} disabled={op.busy} />
      {parsed.unknownMentions.length ? (
        <Text>
          {gt`Unknown mention`} · {parsed.unknownMentions.join(", ")}
        </Text>
      ) : null}
      {op.notice}
      <Action
        label={
          broadcast
            ? gt`Send to everyone`
            : gt`Send` + " · " + targets.map((a) => a.name).join(", ")
        }
        disabled={
          !allowed ||
          op.busy ||
          !targets.length ||
          !!parsed.unknownMentions.length ||
          !parsed.strippedBody
        }
        onPress={submit}
      />
    </>
  );
}
function Reply({
  delivery,
  environmentId,
  open,
  quote,
  disabled,
}: {
  delivery: AgentGroupDelivery;
  environmentId: EnvironmentId;
  open: Context["open"];
  quote: (text: string) => void;
  disabled: boolean;
}) {
  const gt = useGT();
  const detail = useAtomValue(
    environmentThreadDetails.threadAtom({ environmentId, threadId: delivery.threadId }),
  );
  const load = useAtomCommand(threadEnvironment.loadEarlierHistory);
  const messages = detail?.projection.messages ?? [];
  const run = messages.find((m) => m.id === delivery.dispatchedMessageId)?.runId;
  const related = run ? messages.filter((m) => m.runId === run) : [];
  const reply = related.some((m) => m.role === "user" && m.id !== delivery.dispatchedMessageId)
    ? ""
    : related
        .filter((m) => m.role === "assistant")
        .map((m) => m.text)
        .join("\n")
        .trim();
  return (
    <View>
      <Action
        label={
          delivery.agentName +
          " · " +
          (delivery.detail ??
            { sent: gt`Sent`, busy: gt`Busy`, missing: gt`Unavailable`, failed: gt`Failed` }[
              delivery.status
            ])
        }
        onPress={() => open(delivery.threadId)}
      />
      {!run && delivery.dispatchedMessageId && delivery.status === "sent" ? (
        <Action
          label={gt`Load reply`}
          onPress={() => {
            if (delivery.dispatchedMessageId)
              void load({
                environmentId,
                input: {
                  threadId: delivery.threadId,
                  throughEntryId: delivery.dispatchedMessageId,
                  detach: true,
                },
              });
          }}
        />
      ) : null}
      {reply ? (
        <>
          <Text selectable>{reply}</Text>
          <Action label={gt`Quote`} disabled={disabled} onPress={() => quote(reply)} />
        </>
      ) : null}
    </View>
  );
}
