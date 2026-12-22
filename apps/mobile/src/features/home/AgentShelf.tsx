import { useAtomValue } from "@effect/atom-react";
import {
  agentAttentionKind,
  parseGroupMentions,
  resolveDefaultAgentModelSelection,
  toggleMemberMention,
} from "@t3tools/client-runtime/state/agents";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AgentGroupPostId,
  type AgentGroup,
  type AgentGroupDelivery,
  type AgentId,
  type AgentProfile,
  type AgentPresetId,
  type EnvironmentId,
  type ThreadId,
  type AgentFilesSnapshot,
} from "@t3tools/contracts";
import { describeSchedule } from "../settings/scheduledTaskPresentation";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { useVisibleThreadShells, useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment as server } from "../../state/server";
import { threadEnvironment, environmentThreadDetails } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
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
}: {
  value: string;
  set: (s: string) => void;
  label: string;
  multi?: boolean;
  disabled?: boolean;
}) {
  return (
    <TextInput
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
export function AgentShelf({
  environmentId,
  label,
  onOpenThread,
}: {
  environmentId: EnvironmentId;
  label: string;
  onOpenThread: OpenThread;
}) {
  const gt = useGT();
  const [page, set] = useState<Page | null>(null);
  const query = useEnvironmentQuery(
    page && page.kind !== "tools" ? server.agentsLive({ environmentId, input: {} }) : null,
  );
  const threads = useVisibleThreadShells();
  const agents = query.data?.agents ?? [];
  const groups = query.data?.groups ?? [];
  const profile = page?.kind === "profile" ? agents.find((a) => a.id === page.id) : undefined;
  const room = page?.kind === "room" ? groups.find((g) => g.id === page.id) : undefined;
  const pending = agents.flatMap((agent) => {
    const kind = agentAttentionKind(
      threads.find((t) => t.environmentId === environmentId && t.id === agent.threadId),
    );
    return kind ? [{ agent, kind }] : [];
  });
  const back = () => set({ kind: "home" });
  const open = (threadId: ThreadId) => {
    set(null);
    onOpenThread({ environmentId, threadId });
  };
  const ctx = { environmentId, back, open };
  return (
    <View className="px-3">
      <View className="flex-row items-center justify-between">
        <Action label={[label, gt`Agents`].filter(Boolean).join(" · ")} onPress={back} />
        <Action label="MCP" onPress={() => set({ kind: "tools" })} />
      </View>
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
                        {pending.map(({ agent, kind }) => (
                          <Action
                            key={agent.id}
                            label={
                              agent.name +
                              " · " +
                              {
                                approval: gt`Approval needed`,
                                question: gt`Question waiting`,
                                plan: gt`Plan ready`,
                                error: gt`Failed`,
                              }[kind]
                            }
                            onPress={() => open(agent.threadId)}
                          />
                        ))}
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
                      <Profile {...ctx} agent={profile} />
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
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const query = useEnvironmentQuery(server.scheduledTasksLive({ environmentId, input: {} }));
  const tasks = query.data?.tasks.filter((task) => task.threadId === threadId) ?? [];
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

function Profile({ environmentId, agent, back }: Context & { agent: AgentProfile }) {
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
      <BoundTasks environmentId={environmentId} threadId={agent.threadId} />
      {canRemove && !doc ? (
        confirming ? (
          <View className="gap-2 border-t border-border py-2">
            <Text>{gt`Remove ${{ name: agent.name }} from the agent list and its groups?`}</Text>
            <Action
              label={gt`Archive home chat`}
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
