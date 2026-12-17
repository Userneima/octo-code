import type { AgentMcpServer } from "@t3tools/contracts";
import * as Hash from "effect/Hash";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

type Health = NonNullable<AgentMcpServer["codexHealth"]>;
type State = Health["state"];
// Latest observation across Codex sessions, never raw provider errors or tool inputs.
const observations = new Map<string, Health>();
export function codexHealth(name: string) {
  return observations.get(name);
}

// Only correlate display metadata. Do not retain URLs, command arguments or credentials.
export function observationKey(name: string, transport: unknown) {
  if (!transport || typeof transport !== "object") return undefined;
  const url = Reflect.get(transport, "url");
  const command = Reflect.get(transport, "command");
  const args = Reflect.get(transport, "args") ?? [];
  const parts =
    typeof url === "string"
      ? ["http", url]
      : typeof command === "string" &&
          Array.isArray(args) &&
          args.every((a) => typeof a === "string")
        ? ["stdio", command, ...args]
        : undefined;
  return parts
    ? name + ":" + Hash.string(parts.map((part) => part.length + ":" + part).join(""))
    : undefined;
}

export function makeObservationKeys() {
  const seen = new Map<string, string | undefined>();
  return {
    read(servers: unknown) {
      if (!servers || typeof servers !== "object") return;
      for (const [name, transport] of Object.entries(servers)) {
        const key = observationKey(name, transport);
        // Project overrides in a shared app-server make name-only notifications ambiguous.
        if (seen.has(name) && seen.get(name) !== key) {
          const old = seen.get(name);
          if (old) observations.delete(old);
          seen.set(name, undefined);
        } else seen.set(name, key);
      }
    },
    get: (name: string) => seen.get(name),
  };
}

export function connectionFailure(message: string): State | undefined {
  if (/reauthentication required|auth(?:entication)? required|mcp login/i.test(message))
    return "auth";
  if (/timed? out|timeout/i.test(message)) return "timeout";
  if (
    /transport (?:channel )?closed|connection (?:reset|closed|refused|lost)|broken pipe|session (?:not found|expired)|error sending request|failed to connect|network is unreachable|stream disconnected/i.test(
      message,
    )
  )
    return "disconnected";
  return undefined;
}

interface Probe {
  readonly runtimeStatus?: string | null;
  readonly authStatus: string;
}

export function makeCodexMcpRecovery<ProbeError, ReloadError>(options: {
  scope: Scope.Scope;
  observationKey?: (name: string) => string | undefined;
  busy: Effect.Effect<boolean>;
  probe: (threadId: string, name: string) => Effect.Effect<Probe | undefined, ProbeError>;
  reload: Effect.Effect<unknown, ReloadError>;
}) {
  const pending = new Map<
    string,
    {
      threadId: string;
      name: string;
      state: State;
      attempt: number;
      startupChecks: number;
      due: number;
    }
  >();
  let running = false;
  const keyFor = options.observationKey ?? ((name: string) => name);
  const record = (server: string, state: State, now: number) => {
    const name = keyFor(server);
    if (!name) return;
    const lastSuccess = state === "ready" ? now : observations.get(name)?.lastSuccess;
    observations.delete(name);
    observations.set(name, { state, ...(lastSuccess === undefined ? {} : { lastSuccess }) });
    if (observations.size > 256) observations.delete(observations.keys().next().value ?? "");
  };
  // A reload also emits fresh startup events for unrelated failed servers.
  const reloadTimes: number[] = [];
  const cancel = (key: string, server: string) => {
    if (!pending.delete(key)) return;
    const name = keyFor(server);
    if (!name || Array.from(pending.values()).some((p) => p.name === server)) return;
    const latest = observations.get(name);
    if (latest && (latest.state === "starting" || latest.state === "retrying"))
      observations.set(name, { ...latest, state: "cancelled" });
  };
  const delays = [5000, 30000, 120000] as const;
  const recover = Effect.gen(function* () {
    while (pending.size) {
      yield* Effect.sleep(5000);
      const now = yield* Clock.currentTimeMillis;
      const retry = [];
      for (const [key, entry] of pending) {
        if (entry.due > now) continue;
        if (yield* options.busy) break;
        const status = yield* options.probe(entry.threadId, entry.name).pipe(
          Effect.timeout(8000),
          Effect.orElseSucceed(() => undefined),
        );
        if (pending.get(key) !== entry) continue;
        if (
          (status?.runtimeStatus === "connected" &&
            !(entry.state === "disconnected" && entry.attempt === 0)) ||
          status?.runtimeStatus === "authenticationRequired" ||
          status?.authStatus === "notLoggedIn"
        ) {
          pending.delete(key);
          record(entry.name, status.runtimeStatus === "connected" ? "ready" : "auth", now);
          continue;
        }
        if (status?.runtimeStatus === "disabled" || status?.runtimeStatus === "cancelled") {
          cancel(key, entry.name);
          continue;
        }
        if (entry.attempt >= delays.length) {
          pending.delete(key);
          record(entry.name, entry.state === "starting" ? "timeout" : entry.state, now);
          continue;
        }
        if (status?.runtimeStatus === "starting") {
          if (++entry.startupChecks >= 8) {
            pending.delete(key);
            record(entry.name, "timeout", now);
          } else entry.due = now + 15000;
          continue;
        }
        retry.push([key, entry] as const);
      }
      // Codex reloads the entire client. Never replay calls or interrupt an active turn.
      if (retry.length && !(yield* options.busy)) {
        const current = retry.filter(([key, entry]) => pending.get(key) === entry);
        if (!current.length) continue;
        while (reloadTimes.length && now - reloadTimes[0]! >= 300000) reloadTimes.shift();
        if (reloadTimes.length >= delays.length) {
          for (const [key, entry] of current) {
            pending.delete(key);
            record(entry.name, entry.state === "starting" ? "timeout" : entry.state, now);
          }
          continue;
        }
        reloadTimes.push(now);
        for (const [, entry] of current) {
          entry.due = now + (delays[entry.attempt + 1] ?? 15000);
          entry.attempt++;
          entry.startupChecks = 0;
          record(entry.name, "retrying", now);
        }
        yield* options.reload.pipe(Effect.timeout(10000), Effect.ignore);
      }
    }
    running = false;
  });
  const observe = Effect.fn("CodexMcpRecovery.observe")(function* (
    threadId: string,
    name: string,
    state: State,
  ) {
    const key = `${threadId.length}:${threadId}${name}`;
    if (state === "cancelled") {
      cancel(key, name);
      return;
    }
    if (state === "ready" || state === "auth") {
      pending.delete(key);
      record(name, state, yield* Clock.currentTimeMillis);
      return;
    }
    const previous = pending.get(key);
    if (previous) {
      if (state !== "starting") {
        previous.state = state;
        record(name, state, yield* Clock.currentTimeMillis);
      }
      return;
    }
    record(name, state, yield* Clock.currentTimeMillis);
    pending.set(key, {
      threadId,
      name,
      state,
      attempt: 0,
      startupChecks: 0,
      due: (yield* Clock.currentTimeMillis) + delays[0],
    });
    if (!running) {
      running = true;
      yield* recover.pipe(Effect.forkIn(options.scope));
    }
  });
  return {
    observe,
    close(threadId?: string) {
      for (const [key, p] of pending)
        if (threadId === undefined || p.threadId === threadId) cancel(key, p.name);
    },
  };
}
