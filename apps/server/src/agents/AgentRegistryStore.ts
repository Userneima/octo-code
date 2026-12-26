import {
  AgentDocumentName,
  AgentError,
  AgentFilesSnapshot,
  AgentGroup,
  AgentGroupDelivery,
  AgentGroupId,
  AgentGroupPost,
  AgentGroupPostId,
  AgentId,
  AgentProfile,
  AgentsSnapshot,
  type AgentWriteFileInput,
  type ModelSelection,
  type ThreadId,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import {
  deriveAgentSlugBase,
  deriveUniqueAgentHandle,
  isScratchSoulUnedited,
} from "./AgentTemplates.ts";

const REGISTRY_FILE_NAME = "registry.json";
const MAX_GROUP_POSTS = 200;

const PersistedAgentsRegistry = Schema.Struct({
  version: Schema.Literal(1),
  agents: Schema.Array(AgentProfile),
  groups: Schema.Array(AgentGroup),
  retiredSlugs: Schema.optional(Schema.Array(Schema.String)),
});
type PersistedAgentsRegistry = typeof PersistedAgentsRegistry.Type;

const decodeRegistryJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PersistedAgentsRegistry),
);
const encodeRegistryJson = Schema.encodeEffect(
  Schema.fromJsonString(PersistedAgentsRegistry, { space: 2 }),
);

const EMPTY_REGISTRY: PersistedAgentsRegistry = {
  version: 1,
  agents: [],
  groups: [],
  retiredSlugs: [],
};

const isAgentError = Schema.is(AgentError);

const ioError = (message: string, cause?: unknown) =>
  new AgentError({
    reason: "io",
    message: cause instanceof Error ? `${message}: ${cause.message}` : message,
  });

export interface AgentRegistryStoreShape {
  readonly getSnapshot: Effect.Effect<AgentsSnapshot>;
  readonly subscribe: () => Stream.Stream<AgentsSnapshot>;
  readonly getAgent: (agentId: AgentId) => Effect.Effect<Option.Option<AgentProfile>>;
  readonly getAgentByThreadId: (threadId: ThreadId) => Effect.Effect<Option.Option<AgentProfile>>;
  readonly getGroup: (groupId: AgentGroupId) => Effect.Effect<Option.Option<AgentGroup>>;
  readonly assertManagedRoot: (options?: {
    readonly allowMissing?: boolean;
  }) => Effect.Effect<string, AgentError>;
  readonly withGroupDispatchGate: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly claimAgentFolder: (input: {
    readonly name: string;
    readonly presetId: AgentProfile["presetId"];
  }) => Effect.Effect<{ readonly slug: string; readonly folderPath: string }, AgentError>;
  readonly scaffoldAgentFiles: (input: {
    readonly folderPath: string;
    readonly soul: string;
    readonly memory: string;
  }) => Effect.Effect<void, AgentError>;
  readonly removeAgentFolder: (folderPath: string) => Effect.Effect<void, AgentError>;
  readonly addAgent: (
    draft: Omit<AgentProfile, "handle">,
  ) => Effect.Effect<AgentProfile, AgentError>;
  readonly updateAgent: (
    agentId: AgentId,
    updater: (agent: AgentProfile, otherHandles: ReadonlySet<string>) => AgentProfile,
  ) => Effect.Effect<AgentProfile, AgentError>;
  readonly removeAgent: (
    agentId: AgentId,
  ) => Effect.Effect<Option.Option<AgentProfile>, AgentError>;
  readonly upsertGroup: (input: {
    readonly id?: AgentGroupId;
    readonly name: string;
    readonly memberIds: ReadonlyArray<AgentId>;
    readonly expectedName?: string;
    readonly expectedMemberIds?: ReadonlyArray<AgentId>;
  }) => Effect.Effect<AgentGroup, AgentError>;
  readonly removeGroup: (groupId: AgentGroupId) => Effect.Effect<boolean, AgentError>;
  readonly reserveGroupPost: (input: {
    readonly groupId: AgentGroupId;
    readonly text: string;
    readonly broadcast: boolean;
    readonly replyToPostId: AgentGroupPostId | null;
    readonly quotedAuthor: string | null;
    readonly quotedText: string | null;
    readonly targetAgentIds: ReadonlyArray<AgentId>;
    readonly clientPostId?: AgentGroupPostId;
  }) => Effect.Effect<
    {
      readonly group: AgentGroup;
      readonly targets: ReadonlyArray<AgentProfile>;
      readonly post: AgentGroupPost;
      readonly alreadyExists: boolean;
    },
    AgentError
  >;
  readonly finalizeGroupPostDeliveries: (input: {
    readonly groupId: AgentGroupId;
    readonly postId: AgentGroupPostId;
    readonly deliveries: ReadonlyArray<AgentGroupDelivery>;
  }) => Effect.Effect<AgentGroupPost>;
  readonly readAgentFiles: (agentId: AgentId) => Effect.Effect<AgentFilesSnapshot, AgentError>;
  readonly writeAgentFile: (
    input: AgentWriteFileInput,
  ) => Effect.Effect<AgentFilesSnapshot, AgentError>;
  readonly syncThreadModelSelection: (
    threadId: ThreadId,
    modelSelection: ModelSelection,
  ) => Effect.Effect<void>;
  /** What a turn tells the agent of its files; null for a file that could not be read. */
  readonly readTurnDocuments: (agent: AgentProfile) => Effect.Effect<{
    readonly soul: string | null;
    readonly memory: string | null;
    readonly onboardingPending: boolean;
  }>;
  /** The Markdown files directly in the agent's `memory/` folder, named without `.md`. */
  readonly readMemoryNotes: (
    agent: AgentProfile,
  ) => Effect.Effect<ReadonlyArray<{ readonly name: string; readonly text: string }>, AgentError>;
  readonly editMemoryNote: (
    agent: AgentProfile,
    name: string,
    edit: (text: string) => string,
  ) => Effect.Effect<void, AgentError>;
}

export class AgentRegistryStore extends Context.Service<
  AgentRegistryStore,
  AgentRegistryStoreShape
>()("t3/agents/AgentRegistryStore") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const nextUuid = () =>
    random.uuidV4().pipe(Effect.mapError((cause) => ioError("Could not generate UUID", cause)));
  const agentsDir = config.agentsDir;
  const registryPath = path.join(agentsDir, REGISTRY_FILE_NAME);
  // Acquire `groupDispatchGate` strictly outside `writeLock` so membership edits and dispatches never deadlock.
  const groupDispatchGate = yield* Semaphore.make(1);
  const writeLock = yield* Semaphore.make(1);
  const changes = yield* PubSub.unbounded<AgentsSnapshot>();

  const toSnapshot = (state: PersistedAgentsRegistry): AgentsSnapshot => ({
    agents: state.agents,
    groups: state.groups,
    agentsRoot: agentsDir,
    loadError: corruptRegistryReason,
  });

  const isStrictSubpath = (root: string, candidate: string): boolean => {
    const relative = path.relative(root, candidate);
    return (
      relative.length > 0 &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };

  const loadInitialRegistry = Effect.gen(function* () {
    const linkInfo = yield* fs.lstat(registryPath).pipe(Effect.option);
    if (Option.isNone(linkInfo)) {
      return { state: EMPTY_REGISTRY, corruptReason: null as string | null };
    }
    if (linkInfo.value.type !== "File") {
      const reason = `Existing agents registry at "${registryPath}" is not a regular file. Refusing to overwrite it automatically.`;
      yield* Effect.logWarning(reason, { registryPath });
      return { state: EMPTY_REGISTRY, corruptReason: reason };
    }
    const rawResult = yield* fs.readFileString(registryPath).pipe(
      Effect.map((content) => ({ ok: true as const, content })),
      Effect.catch((cause) =>
        Effect.logWarning(
          "Failed to read existing agents registry; locking writes to avoid overwriting data.",
          { registryPath, cause },
        ).pipe(
          Effect.as({
            ok: false as const,
            reason: `Existing agents registry at "${registryPath}" could not be read. Refusing to overwrite it automatically.`,
          }),
        ),
      ),
    );
    if (!rawResult.ok) {
      return { state: EMPTY_REGISTRY, corruptReason: rawResult.reason };
    }
    if (rawResult.content.trim().length === 0) {
      const reason = `Existing agents registry at "${registryPath}" is empty. Refusing to overwrite it automatically.`;
      yield* Effect.logWarning(reason, { registryPath });
      return { state: EMPTY_REGISTRY, corruptReason: reason };
    }
    return yield* decodeRegistryJson(rawResult.content).pipe(
      Effect.map((state) => ({ state, corruptReason: null as string | null })),
      Effect.catch((cause) => {
        const reason = `Existing agents registry at "${registryPath}" is invalid JSON. Refusing to overwrite it automatically.`;
        return Effect.logWarning(reason, { registryPath, cause }).pipe(
          Effect.as({ state: EMPTY_REGISTRY, corruptReason: reason }),
        );
      }),
    );
  });

  const initialLoad = yield* loadInitialRegistry;
  const corruptRegistryReason = initialLoad.corruptReason;
  const stateRef = yield* Ref.make<PersistedAgentsRegistry>(initialLoad.state);

  const assertManagedRoot: AgentRegistryStoreShape["assertManagedRoot"] = Effect.fn(
    "AgentRegistryStore.assertManagedRoot",
  )(function* (options) {
    const resolvedStateDir = path.resolve(config.stateDir);
    const resolvedAgentsDir = path.resolve(agentsDir);
    if (!isStrictSubpath(resolvedStateDir, resolvedAgentsDir)) {
      return yield* new AgentError({
        reason: "invalid",
        message: "Managed agents root must stay inside server stateDir.",
      });
    }
    const rootInfo = yield* fs.lstat(resolvedAgentsDir).pipe(Effect.option);
    if (Option.isNone(rootInfo)) {
      if (options?.allowMissing === true) {
        return resolvedAgentsDir;
      }
      return yield* new AgentError({
        reason: "not_found",
        message: "Managed agents directory does not exist.",
      });
    }
    if (rootInfo.value.type !== "Directory") {
      return yield* new AgentError({
        reason: "invalid",
        message: "Managed agents root must be a real directory, not a symbolic link.",
      });
    }
    const realStateDir = yield* fs
      .realPath(resolvedStateDir)
      .pipe(Effect.mapError((cause) => ioError("Could not resolve state directory", cause)));
    const realAgentsDir = yield* fs
      .realPath(resolvedAgentsDir)
      .pipe(
        Effect.mapError((cause) => ioError("Could not resolve managed agents directory", cause)),
      );
    if (!isStrictSubpath(realStateDir, realAgentsDir)) {
      return yield* new AgentError({
        reason: "invalid",
        message: "Managed agents root resolves outside server stateDir.",
      });
    }
    return realAgentsDir;
  });

  const persistStateLocked = Effect.fn("AgentRegistryStore.persistStateLocked")(function* (
    next: PersistedAgentsRegistry,
  ) {
    if (corruptRegistryReason !== null) {
      return yield* new AgentError({ reason: "io", message: corruptRegistryReason });
    }
    const allowedRoot = yield* assertManagedRoot({ allowMissing: true });
    yield* fs
      .makeDirectory(allowedRoot, { recursive: true })
      .pipe(Effect.mapError((cause) => ioError("Could not create agents directory", cause)));
    const realRoot = yield* assertManagedRoot();
    const targetRegistryPath = path.join(realRoot, REGISTRY_FILE_NAME);
    const registryInfo = yield* fs.lstat(targetRegistryPath).pipe(Effect.option);
    if (Option.isSome(registryInfo) && registryInfo.value.type !== "File") {
      return yield* new AgentError({
        reason: "invalid",
        message: "Agents registry path must be a regular file, not a symbolic link.",
      });
    }
    const tempPath = path.join(realRoot, `.${REGISTRY_FILE_NAME}.tmp.${yield* nextUuid()}`);
    const encoded = `${yield* encodeRegistryJson(next).pipe(
      Effect.mapError((cause) => ioError("Could not encode agents registry", cause)),
    )}\n`;
    yield* fs
      .writeFileString(tempPath, encoded)
      .pipe(
        Effect.mapError((cause) => ioError("Could not write temporary agents registry", cause)),
      );
    yield* fs.rename(tempPath, targetRegistryPath).pipe(
      Effect.tapError(() => fs.remove(tempPath).pipe(Effect.ignore)),
      Effect.mapError((cause) => ioError("Could not commit agents registry", cause)),
    );
    yield* Ref.set(stateRef, next);
    const snapshot = toSnapshot(next);
    yield* PubSub.publish(changes, snapshot);
    return snapshot;
  });

  const mutateRegistry = <A>(
    fn: (
      current: PersistedAgentsRegistry,
    ) => Effect.Effect<readonly [PersistedAgentsRegistry, A], AgentError>,
  ): Effect.Effect<A, AgentError> =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        if (corruptRegistryReason !== null) {
          return yield* new AgentError({ reason: "io", message: corruptRegistryReason });
        }
        const current = yield* Ref.get(stateRef);
        const [next, result] = yield* fn(current);
        if (next !== current) {
          yield* persistStateLocked(next);
        }
        return result;
      }),
    );

  const assertManagedFolder = Effect.fn("AgentRegistryStore.assertManagedFolder")(function* (
    folderPath: string,
    options?: { readonly allowMissing?: boolean },
  ) {
    const resolvedRoot = path.resolve(agentsDir);
    const resolvedFolder = path.resolve(folderPath);
    if (!isStrictSubpath(resolvedRoot, resolvedFolder)) {
      return yield* new AgentError({
        reason: "invalid",
        message: "Agent folder path must stay inside the managed agents directory.",
      });
    }
    const rootInfo = yield* fs.lstat(resolvedRoot).pipe(Effect.option);
    if (Option.isNone(rootInfo)) {
      if (options?.allowMissing === true) {
        yield* assertManagedRoot({ allowMissing: true });
        return resolvedFolder;
      }
      return yield* new AgentError({
        reason: "not_found",
        message: "Managed agents directory does not exist.",
      });
    }
    const realRoot = yield* assertManagedRoot();
    const linkInfo = yield* fs.lstat(resolvedFolder).pipe(Effect.option);
    if (Option.isNone(linkInfo)) {
      if (options?.allowMissing === true) {
        return path.join(realRoot, path.relative(resolvedRoot, resolvedFolder));
      }
      return yield* new AgentError({
        reason: "not_found",
        message: "Agent workspace folder does not exist.",
      });
    }
    if (linkInfo.value.type !== "Directory") {
      return yield* new AgentError({
        reason: "invalid",
        message: "Agent workspace folder must be a real directory, not a symbolic link.",
      });
    }
    const realFolder = yield* fs
      .realPath(resolvedFolder)
      .pipe(Effect.mapError((cause) => ioError("Could not resolve agent folder", cause)));
    if (!isStrictSubpath(realRoot, realFolder)) {
      return yield* new AgentError({
        reason: "invalid",
        message: "Agent folder resolves outside the managed agents directory.",
      });
    }
    return realFolder;
  });

  const assertSafeManagedFile = Effect.fn("AgentRegistryStore.assertSafeManagedFile")(function* (
    realFolder: string,
    fileName: AgentDocumentName,
  ) {
    const targetPath = path.join(realFolder, fileName);
    const linkInfo = yield* fs.lstat(targetPath).pipe(Effect.option);
    if (Option.isNone(linkInfo)) {
      return { targetPath, info: Option.none<FileSystem.File.Info>() };
    }
    if (linkInfo.value.type !== "File") {
      return yield* new AgentError({
        reason: "invalid",
        message: `${fileName} must be a regular file inside the agent folder.`,
      });
    }
    const realTarget = yield* fs
      .realPath(targetPath)
      .pipe(Effect.mapError((cause) => ioError(`Could not resolve ${fileName}`, cause)));
    if (!isStrictSubpath(realFolder, realTarget)) {
      return yield* new AgentError({
        reason: "invalid",
        message: `${fileName} resolves outside the agent folder.`,
      });
    }
    return { targetPath: realTarget, info: linkInfo };
  });

  const readDocumentState = Effect.fn("AgentRegistryStore.readDocumentState")(function* (
    realFolder: string,
    fileName: AgentDocumentName,
  ) {
    const { targetPath, info } = yield* assertSafeManagedFile(realFolder, fileName);
    if (Option.isNone(info)) {
      return { content: "", exists: false, updatedAt: null } as const;
    }
    const content = yield* fs
      .readFileString(targetPath)
      .pipe(Effect.mapError((cause) => ioError(`Could not read ${fileName}`, cause)));
    const mtime = Option.getOrUndefined(info.value.mtime);
    return {
      content,
      exists: true,
      updatedAt: mtime ? mtime.toISOString() : null,
    } as const;
  });

  const requireAgentInState = (state: PersistedAgentsRegistry, agentId: AgentId) => {
    const found = state.agents.find((agent) => agent.id === agentId);
    if (found === undefined) {
      return Effect.fail(
        new AgentError({ reason: "not_found", message: `Agent "${agentId}" was not found.` }),
      );
    }
    return Effect.succeed(found);
  };

  const readFilesForAgent = Effect.fn("AgentRegistryStore.readFilesForAgent")(function* (
    agent: AgentProfile,
  ): Effect.fn.Return<AgentFilesSnapshot, AgentError> {
    const folder = yield* assertManagedFolder(agent.folderPath, { allowMissing: true });
    const exists = yield* fs.exists(folder).pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return {
        agentId: agent.id,
        folderPath: agent.folderPath,
        soul: { content: "", exists: false, updatedAt: null },
        memory: { content: "", exists: false, updatedAt: null },
      };
    }
    const realFolder = yield* assertManagedFolder(agent.folderPath);
    const [soul, memory] = yield* Effect.all(
      [readDocumentState(realFolder, "SOUL.md"), readDocumentState(realFolder, "MEMORY.md")],
      { concurrency: "unbounded" },
    );
    return {
      agentId: agent.id,
      folderPath: agent.folderPath,
      soul,
      memory,
    };
  });

  const claimAgentFolder: AgentRegistryStoreShape["claimAgentFolder"] = Effect.fn(
    "AgentRegistryStore.claimAgentFolder",
  )(function* ({ name, presetId }) {
    if (corruptRegistryReason !== null) {
      return yield* new AgentError({ reason: "io", message: corruptRegistryReason });
    }
    const allowedRoot = yield* assertManagedRoot({ allowMissing: true });
    yield* fs
      .makeDirectory(allowedRoot, { recursive: true })
      .pipe(Effect.mapError((cause) => ioError("Could not create agents directory", cause)));
    const realRoot = yield* assertManagedRoot();
    const state = yield* Ref.get(stateRef);
    const blockedSlugs = new Set<string>([
      ...state.agents.map((candidate) => candidate.slug),
      ...(state.retiredSlugs ?? []),
    ]);
    const base = deriveAgentSlugBase(name, presetId);
    for (let attempt = 1; attempt <= 500; attempt += 1) {
      const slug = attempt === 1 ? base : `${base}-${attempt}`;
      if (blockedSlugs.has(slug)) continue;
      const realCandidate = path.join(realRoot, slug);
      const folderPath = path.join(agentsDir, slug);
      const created = yield* fs.makeDirectory(realCandidate, { recursive: false }).pipe(
        Effect.as(true),
        Effect.catch((cause) => {
          if (
            typeof cause === "object" &&
            cause !== null &&
            "reason" in cause &&
            typeof cause.reason === "object" &&
            cause.reason !== null &&
            "_tag" in cause.reason &&
            cause.reason._tag === "AlreadyExists"
          ) {
            return Effect.succeed(false);
          }
          const text = String(cause);
          if (text.includes("AlreadyExists") || text.includes("EEXIST")) {
            return Effect.succeed(false);
          }
          return Effect.fail(ioError(`Could not create agent folder "${slug}"`, cause));
        }),
      );
      if (created) {
        return { slug, folderPath };
      }
    }
    const fallbackSlug = `${base}-${(yield* nextUuid()).slice(0, 8)}`;
    const realFallback = path.join(realRoot, fallbackSlug);
    const fallbackPath = path.join(agentsDir, fallbackSlug);
    yield* fs
      .makeDirectory(realFallback, { recursive: false })
      .pipe(Effect.mapError((cause) => ioError("Could not allocate agent folder", cause)));
    return { slug: fallbackSlug, folderPath: fallbackPath };
  });

  const scaffoldAgentFiles: AgentRegistryStoreShape["scaffoldAgentFiles"] = Effect.fn(
    "AgentRegistryStore.scaffoldAgentFiles",
  )(function* ({ folderPath, soul, memory }) {
    const targetFolder = yield* assertManagedFolder(folderPath, { allowMissing: true });
    yield* fs
      .makeDirectory(targetFolder, { recursive: true })
      .pipe(Effect.mapError((cause) => ioError("Could not ensure agent folder", cause)));
    const realFolder = yield* assertManagedFolder(folderPath);
    const [soulFile, memoryFile] = yield* Effect.all(
      [
        assertSafeManagedFile(realFolder, "SOUL.md"),
        assertSafeManagedFile(realFolder, "MEMORY.md"),
      ],
      { concurrency: "unbounded" },
    );
    yield* Effect.all(
      [
        fs
          .writeFileString(soulFile.targetPath, soul)
          .pipe(Effect.mapError((cause) => ioError("Could not write SOUL.md", cause))),
        fs
          .writeFileString(memoryFile.targetPath, memory)
          .pipe(Effect.mapError((cause) => ioError("Could not write MEMORY.md", cause))),
      ],
      { concurrency: "unbounded" },
    );
  });

  const removeAgentFolder: AgentRegistryStoreShape["removeAgentFolder"] = Effect.fn(
    "AgentRegistryStore.removeAgentFolder",
  )(function* (folderPath) {
    yield* assertManagedRoot({ allowMissing: true });
    const rootInfo = yield* fs.lstat(path.resolve(agentsDir)).pipe(Effect.option);
    if (Option.isNone(rootInfo)) return;
    yield* assertManagedRoot();
    const exists = yield* fs.lstat(path.resolve(folderPath)).pipe(Effect.option);
    if (Option.isNone(exists)) return;
    const realFolder = yield* assertManagedFolder(folderPath);
    yield* fs
      .remove(realFolder, { recursive: true, force: true })
      .pipe(Effect.mapError((cause) => ioError("Could not delete agent folder", cause)));
  });

  const getSnapshot: AgentRegistryStoreShape["getSnapshot"] = Ref.get(stateRef).pipe(
    Effect.map(toSnapshot),
  );

  const subscribe: AgentRegistryStoreShape["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const initial = yield* getSnapshot;
        return Stream.concat(Stream.succeed(initial), Stream.fromSubscription(subscription));
      }),
    );

  const getAgent: AgentRegistryStoreShape["getAgent"] = (agentId) =>
    Ref.get(stateRef).pipe(
      Effect.map((state) => Option.fromUndefinedOr(state.agents.find((a) => a.id === agentId))),
    );

  const getAgentByThreadId: AgentRegistryStoreShape["getAgentByThreadId"] = (threadId) =>
    Ref.get(stateRef).pipe(
      Effect.map((state) =>
        Option.fromUndefinedOr(state.agents.find((a) => a.threadId === threadId)),
      ),
    );

  const getGroup: AgentRegistryStoreShape["getGroup"] = (groupId) =>
    Ref.get(stateRef).pipe(
      Effect.map((state) => Option.fromUndefinedOr(state.groups.find((g) => g.id === groupId))),
    );

  const addAgent: AgentRegistryStoreShape["addAgent"] = (draft) =>
    mutateRegistry((current) => {
      const handle = deriveUniqueAgentHandle(
        draft.name,
        new Set(current.agents.map((candidate) => candidate.handle)),
      );
      const agent: AgentProfile = { ...draft, handle };
      return Effect.succeed([{ ...current, agents: [...current.agents, agent] }, agent] as const);
    });

  const updateAgent: AgentRegistryStoreShape["updateAgent"] = (agentId, updater) =>
    mutateRegistry((current) =>
      Effect.gen(function* () {
        const existing = yield* requireAgentInState(current, agentId);
        const otherHandles = new Set(
          current.agents
            .filter((candidate) => candidate.id !== agentId)
            .map((candidate) => candidate.handle),
        );
        const updated = updater(existing, otherHandles);
        const next: PersistedAgentsRegistry = {
          ...current,
          agents: current.agents.map((candidate) =>
            candidate.id === agentId ? updated : candidate,
          ),
        };
        return [next, updated] as const;
      }),
    );

  const withGroupDispatchGate: AgentRegistryStoreShape["withGroupDispatchGate"] = (effect) =>
    groupDispatchGate.withPermits(1)(effect);

  const removeAgent: AgentRegistryStoreShape["removeAgent"] = (agentId) =>
    withGroupDispatchGate(
      mutateRegistry((current) =>
        Effect.gen(function* () {
          const existing = current.agents.find((candidate) => candidate.id === agentId);
          if (existing === undefined) {
            return [current, Option.none<AgentProfile>()] as const;
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          const retired = new Set(current.retiredSlugs ?? []);
          retired.add(existing.slug);
          const next: PersistedAgentsRegistry = {
            ...current,
            agents: current.agents.filter((candidate) => candidate.id !== agentId),
            groups: current.groups.map((group) =>
              group.memberIds.includes(agentId)
                ? {
                    ...group,
                    memberIds: group.memberIds.filter((memberId) => memberId !== agentId),
                    updatedAt: now,
                  }
                : group,
            ),
            retiredSlugs: [...retired],
          };
          return [next, Option.some(existing)] as const;
        }),
      ),
    );

  const upsertGroup: AgentRegistryStoreShape["upsertGroup"] = (input) =>
    withGroupDispatchGate(
      mutateRegistry((current) =>
        Effect.gen(function* () {
          const validIds = new Set(current.agents.map((agent) => agent.id));
          const dedupedMembers: Array<AgentId> = [];
          for (const memberId of input.memberIds) {
            if (validIds.has(memberId) && !dedupedMembers.includes(memberId)) {
              dedupedMembers.push(memberId);
            }
          }
          const now = DateTime.formatIso(yield* DateTime.now);
          if (input.id !== undefined) {
            const existing = current.groups.find((candidate) => candidate.id === input.id);
            if (existing === undefined) {
              return yield* new AgentError({
                reason: "not_found",
                message: `Group "${input.id}" was not found.`,
              });
            }
            const nameMismatch =
              input.expectedName !== undefined && existing.name !== input.expectedName;
            const membersMismatch =
              input.expectedMemberIds !== undefined &&
              (existing.memberIds.length !== input.expectedMemberIds.length ||
                existing.memberIds.some((id, idx) => id !== input.expectedMemberIds![idx]));
            if (nameMismatch || membersMismatch) {
              return yield* new AgentError({
                reason: "conflict",
                message:
                  "Group settings changed in another view. Close and reopen group settings to review the latest members.",
              });
            }
            const updated: AgentGroup = {
              ...existing,
              name: input.name,
              memberIds: dedupedMembers,
              updatedAt: now,
            };
            const next: PersistedAgentsRegistry = {
              ...current,
              groups: current.groups.map((candidate) =>
                candidate.id === input.id ? updated : candidate,
              ),
            };
            return [next, updated] as const;
          }
          const created: AgentGroup = {
            id: AgentGroupId.make(`agent-group:${yield* nextUuid()}`),
            name: input.name,
            memberIds: dedupedMembers,
            posts: [],
            createdAt: now,
            updatedAt: now,
          };
          const next: PersistedAgentsRegistry = {
            ...current,
            groups: [...current.groups, created],
          };
          return [next, created] as const;
        }),
      ),
    );

  const removeGroup: AgentRegistryStoreShape["removeGroup"] = (groupId) =>
    withGroupDispatchGate(
      mutateRegistry((current) => {
        if (!current.groups.some((candidate) => candidate.id === groupId)) {
          return Effect.succeed([current, false] as const);
        }
        const next: PersistedAgentsRegistry = {
          ...current,
          groups: current.groups.filter((candidate) => candidate.id !== groupId),
        };
        return Effect.succeed([next, true] as const);
      }),
    );

  const reserveGroupPost: AgentRegistryStoreShape["reserveGroupPost"] = (input) =>
    mutateRegistry<{
      readonly group: AgentGroup;
      readonly targets: ReadonlyArray<AgentProfile>;
      readonly post: AgentGroupPost;
      readonly alreadyExists: boolean;
    }>((current) =>
      Effect.gen(function* () {
        const existing = current.groups.find((candidate) => candidate.id === input.groupId);
        if (existing === undefined) {
          return yield* new AgentError({
            reason: "not_found",
            message: `Group "${input.groupId}" was not found.`,
          });
        }
        if (input.clientPostId !== undefined) {
          const duplicate = existing.posts.find((candidate) => candidate.id === input.clientPostId);
          if (duplicate !== undefined) {
            return [
              current,
              {
                group: existing,
                targets: [] as ReadonlyArray<AgentProfile>,
                post: duplicate,
                alreadyExists: true,
              },
            ] as const;
          }
        }
        const agentById = new Map(current.agents.map((agent) => [agent.id, agent] as const));
        const uniqueTargets: Array<AgentProfile> = [];
        const seen = new Set<AgentId>();
        for (const targetId of input.targetAgentIds) {
          if (seen.has(targetId)) continue;
          const agent = existing.memberIds.includes(targetId) ? agentById.get(targetId) : undefined;
          if (agent === undefined) {
            return yield* new AgentError({
              reason: "conflict",
              message: "Group members changed before sending. Review recipients and try again.",
            });
          }
          seen.add(targetId);
          uniqueTargets.push(agent);
        }
        if (uniqueTargets.length === 0) {
          return yield* new AgentError({
            reason: "invalid",
            message: "Select at least one group member to receive the message.",
          });
        }
        const now = DateTime.formatIso(yield* DateTime.now);
        const post: AgentGroupPost = {
          id: input.clientPostId ?? AgentGroupPostId.make(`group-post:${yield* nextUuid()}`),
          text: input.text,
          broadcast: input.broadcast,
          replyToPostId: input.replyToPostId,
          quotedAuthor: input.quotedAuthor,
          quotedText: input.quotedText,
          deliveries: [],
          createdAt: now,
        };
        const updatedGroup: AgentGroup = {
          ...existing,
          posts: [...existing.posts, post].slice(-MAX_GROUP_POSTS),
          updatedAt: now,
        };
        const next: PersistedAgentsRegistry = {
          ...current,
          groups: current.groups.map((candidate) =>
            candidate.id === existing.id ? updatedGroup : candidate,
          ),
        };
        return [
          next,
          { group: updatedGroup, targets: uniqueTargets, post, alreadyExists: false },
        ] as const;
      }),
    );

  const finalizeGroupPostDeliveries: AgentRegistryStoreShape["finalizeGroupPostDeliveries"] = ({
    groupId,
    postId,
    deliveries,
  }) =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(stateRef);
        const existingGroup = current.groups.find((candidate) => candidate.id === groupId);
        const existingPost = existingGroup?.posts.find((candidate) => candidate.id === postId);
        const fallbackPost: AgentGroupPost = existingPost
          ? { ...existingPost, deliveries }
          : {
              id: postId,
              text: "",
              broadcast: false,
              replyToPostId: null,
              quotedAuthor: null,
              quotedText: null,
              deliveries,
              createdAt: DateTime.formatIso(yield* DateTime.now),
            };
        if (existingGroup === undefined || existingPost === undefined) {
          return fallbackPost;
        }
        const updatedGroup: AgentGroup = {
          ...existingGroup,
          posts: existingGroup.posts.map((candidate) =>
            candidate.id === postId ? fallbackPost : candidate,
          ),
        };
        const next: PersistedAgentsRegistry = {
          ...current,
          groups: current.groups.map((candidate) =>
            candidate.id === groupId ? updatedGroup : candidate,
          ),
        };
        // Update live memory first so retries cannot lose delivery receipts even if disk flush fails.
        yield* Ref.set(stateRef, next);
        yield* PubSub.publish(changes, toSnapshot(next));
        yield* persistStateLocked(next).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not flush finalized group post deliveries to disk.", {
              groupId,
              postId,
              cause,
            }),
          ),
        );
        return fallbackPost;
      }),
    );

  const readAgentFiles: AgentRegistryStoreShape["readAgentFiles"] = Effect.fn(
    "AgentRegistryStore.readAgentFiles",
  )(function* (agentId) {
    const state = yield* Ref.get(stateRef);
    const agent = yield* requireAgentInState(state, agentId);
    return yield* readFilesForAgent(agent);
  });

  const writeAgentFile: AgentRegistryStoreShape["writeAgentFile"] = Effect.fn(
    "AgentRegistryStore.writeAgentFile",
  )(function* ({ agentId, fileName, content, expectedContent }) {
    const updatedSnapshot = yield* writeLock.withPermits(1)(
      Effect.gen(function* () {
        const state = yield* Ref.get(stateRef);
        const agent = yield* requireAgentInState(state, agentId);
        const targetFolder = yield* assertManagedFolder(agent.folderPath, { allowMissing: true });
        yield* fs
          .makeDirectory(targetFolder, { recursive: true })
          .pipe(Effect.mapError((cause) => ioError("Could not ensure agent folder", cause)));
        const realFolder = yield* assertManagedFolder(agent.folderPath);
        const { targetPath } = yield* assertSafeManagedFile(realFolder, fileName);
        if (expectedContent !== undefined) {
          const currentDoc = yield* readDocumentState(realFolder, fileName);
          if (currentDoc.content !== expectedContent) {
            return yield* new AgentError({
              reason: "conflict",
              message: `${fileName} changed on disk since you opened it. Reload to review the latest version.`,
            });
          }
        }
        const tempPath = path.join(realFolder, `.${fileName}.tmp.${yield* nextUuid()}`);
        yield* fs
          .writeFileString(tempPath, content)
          .pipe(Effect.mapError((cause) => ioError(`Could not write ${fileName}`, cause)));
        yield* fs.rename(tempPath, targetPath).pipe(
          Effect.tapError(() => fs.remove(tempPath).pipe(Effect.ignore)),
          Effect.mapError((cause) => ioError(`Could not save ${fileName}`, cause)),
        );
        return { agent, files: yield* readFilesForAgent(agent) };
      }),
    );
    if (
      fileName === "SOUL.md" &&
      updatedSnapshot.agent.onboardingPending &&
      !isScratchSoulUnedited(content)
    ) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* updateAgent(agentId, (current) => ({
        ...current,
        onboardingPending: false,
        updatedAt: now,
      })).pipe(Effect.ignore);
    }
    return updatedSnapshot.files;
  });

  // Only the Home Chat's model is the agent's default; side chats keep their own.
  const syncThreadModelSelection: AgentRegistryStoreShape["syncThreadModelSelection"] = Effect.fn(
    "AgentRegistryStore.syncThreadModelSelection",
  )(function* (threadId, modelSelection) {
    const existing = yield* getAgentByThreadId(threadId);
    if (Option.isNone(existing)) return;
    if (modelSelectionsEqual(existing.value.modelSelection, modelSelection)) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* updateAgent(existing.value.id, (current) => ({
      ...current,
      modelSelection,
      updatedAt: now,
    })).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not sync agent model selection", {
          agentId: existing.value.id,
          threadId,
          cause,
        }),
      ),
    );
  });

  const readTurnDocuments: AgentRegistryStoreShape["readTurnDocuments"] = Effect.fn(
    "AgentRegistryStore.readTurnDocuments",
  )(function* (agent) {
    const files = yield* readFilesForAgent(agent).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read agent files for turn context", {
          agentId: agent.id,
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    let onboardingPending = agent.onboardingPending;
    if (onboardingPending && files?.soul.exists && !isScratchSoulUnedited(files.soul.content)) {
      onboardingPending = false;
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* updateAgent(agent.id, (current) => ({
        ...current,
        onboardingPending: false,
        updatedAt: now,
      })).pipe(Effect.ignore);
    }
    return {
      soul: files?.soul.content ?? null,
      memory: files?.memory.content ?? null,
      onboardingPending,
    };
  });

  const memoryNotesFolder = Effect.fn("AgentRegistryStore.memoryNotesFolder")(function* (
    agent: AgentProfile,
  ) {
    const realFolder = yield* assertManagedFolder(agent.folderPath);
    const notesFolder = path.join(realFolder, "memory");
    const info = yield* fs.lstat(notesFolder).pipe(Effect.option);
    if (Option.isSome(info) && info.value.type !== "Directory") {
      return yield* new AgentError({
        reason: "invalid",
        message: "The agent's memory folder must be a real directory, not a symbolic link.",
      });
    }
    return { notesFolder, exists: Option.isSome(info) };
  });

  const readMemoryNotes: AgentRegistryStoreShape["readMemoryNotes"] = Effect.fn(
    "AgentRegistryStore.readMemoryNotes",
  )(function* (agent) {
    const { notesFolder, exists } = yield* memoryNotesFolder(agent);
    if (!exists) return [];
    const names = yield* fs
      .readDirectory(notesFolder)
      .pipe(Effect.mapError((cause) => ioError("Could not list the agent's notes", cause)));
    const notes = yield* Effect.forEach(
      names.filter((name) => name.endsWith(".md")).toSorted(),
      (fileName) => {
        const notePath = path.join(notesFolder, fileName);
        return fs.lstat(notePath).pipe(
          Effect.flatMap((info) =>
            info.type === "File" ? fs.readFileString(notePath) : Effect.succeed(null),
          ),
          Effect.map((text) => (text === null ? null : { name: fileName.slice(0, -3), text })),
          Effect.mapError((cause) => ioError(`Could not read memory/${fileName}`, cause)),
        );
      },
    );
    return notes.filter((note) => note !== null);
  });

  const editMemoryNote: AgentRegistryStoreShape["editMemoryNote"] = Effect.fn(
    "AgentRegistryStore.editMemoryNote",
  )(function* (agent, name, edit) {
    const { notesFolder } = yield* memoryNotesFolder(agent);
    const notePath = path.join(notesFolder, `${name}.md`);
    const tempPath = path.join(notesFolder, `.${name}.tmp.${yield* nextUuid()}`);
    yield* Effect.gen(function* () {
      yield* fs.makeDirectory(notesFolder, { recursive: true });
      const info = yield* fs.lstat(notePath).pipe(Effect.option);
      if (Option.isSome(info) && info.value.type !== "File") {
        return yield* new AgentError({
          reason: "invalid",
          message: `memory/${name}.md must be a regular file inside the agent folder.`,
        });
      }
      const text = Option.isNone(info) ? "" : yield* fs.readFileString(notePath);
      const next = edit(text);
      if (next === text) return;
      yield* fs.writeFileString(tempPath, next);
      yield* fs
        .rename(tempPath, notePath)
        .pipe(Effect.tapError(() => fs.remove(tempPath).pipe(Effect.ignore)));
    }).pipe(
      Effect.mapError((cause) =>
        isAgentError(cause) ? cause : ioError(`Could not save memory/${name}.md`, cause),
      ),
      writeLock.withPermits(1),
    );
  });

  return AgentRegistryStore.of({
    getSnapshot,
    subscribe,
    getAgent,
    getAgentByThreadId,
    getGroup,
    assertManagedRoot,
    withGroupDispatchGate,
    claimAgentFolder,
    scaffoldAgentFiles,
    removeAgentFolder,
    addAgent,
    updateAgent,
    removeAgent,
    upsertGroup,
    removeGroup,
    reserveGroupPost,
    finalizeGroupPostDeliveries,
    readAgentFiles,
    writeAgentFile,
    syncThreadModelSelection,
    readTurnDocuments,
    readMemoryNotes,
    editMemoryNote,
  });
});

export const layer = Layer.effect(AgentRegistryStore, make);
