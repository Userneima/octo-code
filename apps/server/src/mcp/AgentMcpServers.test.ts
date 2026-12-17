import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as TestClock from "effect/testing/TestClock";
import {
  codexHealth,
  makeCodexMcpRecovery,
  makeObservationKeys,
  observationKey,
} from "./CodexMcpRecovery.ts";
import * as AgentMcpServers from "./AgentMcpServers.ts";
import { parseClaudeJson, parseCodexToml } from "./AgentMcpServers.ts";

it("brings references along and leaves written secrets for the user", () => {
  const [server] = parseClaudeJson(
    JSON.stringify({
      mcpServers: {
        tracker: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: {
            Authorization: "Bearer sk-live-123",
            "X-Team": "${TEAM_ID}",
            "X-Key": "${KEY:-sk-live-456}",
          },
        },
      },
    }),
  );
  assert.deepStrictEqual(server?.transport, {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", value: "", sensitive: true },
      { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
      { name: "X-Key", value: "", sensitive: true },
    ],
  });
  assert.deepStrictEqual(server?.valuesToEnter, ["Authorization header", "X-Key header"]);
});

it("reads Codex's passed-through variables and bearer token as references", () => {
  const servers = parseCodexToml(`
[mcp_servers.notes]
command = "notes-mcp"
args = ["--stdio"]
env_vars = ["NOTES_HOME", "NOTES_TEAM"]
cwd = "/srv"

[mcp_servers.notes.env]
NOTES_TEAM = "\${TEAM}"

[mcp_servers.tracker]
url = "https://tracker.example/mcp"
bearer_token_env_var = "TRACKER_TOKEN"
enabled = false
`);
  assert.deepStrictEqual(
    servers.map(({ name, transport, dropped, disabled }) => ({
      name,
      transport,
      dropped,
      disabled,
    })),
    [
      {
        name: "notes",
        transport: {
          type: "stdio",
          command: "notes-mcp",
          args: ["--stdio"],
          // The value written out wins over the one passed through; an unset one is skipped.
          env: [
            { name: "NOTES_TEAM", value: "${TEAM}", sensitive: false },
            { name: "NOTES_HOME", value: "${NOTES_HOME:-}", sensitive: false },
          ],
        },
        dropped: ["cwd"],
        disabled: false,
      },
      {
        name: "tracker",
        transport: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: [{ name: "Authorization", value: "Bearer ${TRACKER_TOKEN}", sensitive: false }],
        },
        dropped: [],
        disabled: true,
      },
    ],
  );
});

it.effect("lists a server several agents share once, with each file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const notes = { command: "notes-mcp", args: [] };
    yield* fs.writeFileString(
      path.join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { notes, old: { type: "sse", url: "https://old.example" } } }),
    );
    yield* fs.makeDirectory(path.join(home, ".cursor"));
    // Cursor allows comments.
    yield* fs.writeFileString(
      path.join(home, ".cursor", "mcp.json"),
      `{ // mine\n "mcpServers": ${JSON.stringify({ notes })} }`,
    );
    const agentServers = yield* AgentMcpServers.AgentMcpServers;
    const { servers } = yield* agentServers.list.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, {}),
    );
    assert.deepStrictEqual(
      servers.map(({ name, unsupported, sources }) => ({ name, unsupported, sources })),
      [
        {
          name: "notes",
          unsupported: undefined,
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
            {
              agent: "Grok Build",
              driver: ProviderDriverKind.make("cursor"),
              file: "~/.cursor/mcp.json",
            },
          ],
        },
        {
          name: "old",
          unsupported: "sse",
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
          ],
        },
      ],
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(AgentMcpServers.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.effect("coalesces Codex reconnects at idle, respects sign-in and stops after recovery", () =>
  Effect.gen(function* () {
    let busy = true;
    let loads = 0;
    const recovery = makeCodexMcpRecovery({
      scope: yield* Effect.scope,
      busy: Effect.sync(() => busy),
      probe: (_threadId, name) =>
        Effect.succeed({
          runtimeStatus: name === "locked" ? "authenticationRequired" : "failed",
          authStatus: "unknown",
        }),
      reload: Effect.sync(() => {
        loads++;
      }),
    });
    yield* recovery.observe("t", "locked", "failed");
    yield* recovery.observe("t", "slow", "starting");
    yield* recovery.observe("t", "one", "disconnected");
    yield* recovery.observe("t", "two", "timeout");
    yield* TestClock.adjust(5000);
    assert.equal(loads, 0);
    busy = false;
    yield* recovery.observe("t", "slow", "ready");
    yield* TestClock.adjust(5000);
    assert.equal(loads, 1);
    assert.equal(codexHealth("locked")?.state, "auth");
    assert.equal(codexHealth("one")?.state, "retrying");
    yield* recovery.observe("t", "one", "ready");
    yield* recovery.observe("t", "two", "ready");
    yield* TestClock.adjust(60000);
    assert.equal(loads, 1);
    assert.isNumber(codexHealth("two")?.lastSuccess);
  }),
);
it.effect("limits repeated startup failures and cancels recovery on close", () =>
  Effect.gen(function* () {
    let loads = 0;
    const recovery = makeCodexMcpRecovery({
      scope: yield* Effect.scope,
      busy: Effect.succeed(false),
      probe: () => Effect.succeed({ runtimeStatus: "failed", authStatus: "unsupported" }),
      reload: Effect.sync(() => {
        loads++;
      }),
    });
    yield* recovery.observe("t", "bad", "failed");
    yield* TestClock.adjust(200000);
    assert.equal(loads, 3);
    assert.equal(codexHealth("bad")?.state, "failed");
    yield* recovery.observe("t", "another", "starting");
    recovery.close("t");
    assert.equal(codexHealth("another")?.state, "cancelled");
    yield* TestClock.adjust(60000);
    assert.equal(loads, 3);
  }),
);

it.effect("leaves slow starts alone and separates project endpoints", () =>
  Effect.gen(function* () {
    const keys = makeObservationKeys();
    const endpoint = { url: "https://example.org/notes" };
    keys.read({ notes: endpoint });
    const key = observationKey("notes", endpoint)!;
    let starting = true;
    let reloads = 0;
    const recovery = makeCodexMcpRecovery({
      scope: yield* Effect.scope,
      observationKey: keys.get,
      busy: Effect.succeed(false),
      probe: () =>
        Effect.succeed({ runtimeStatus: starting ? "starting" : "failed", authStatus: "unknown" }),
      reload: Effect.sync(() => {
        reloads++;
      }),
    });
    yield* recovery.observe("a", "notes", "starting");
    yield* recovery.observe("b", "notes", "starting");
    recovery.close("b");
    assert.equal(codexHealth(key)?.state, "starting");
    yield* TestClock.adjust(40000);
    assert.equal(reloads, 0);
    starting = false;
    yield* recovery.observe("a", "notes", "failed");
    yield* TestClock.adjust(10000);
    assert.equal(reloads, 1);
    yield* recovery.observe("a", "notes", "ready");
    assert.equal(codexHealth(key)?.state, "ready");
    keys.read({ notes: { url: "https://example.org/other" } });
    assert.isUndefined(keys.get("notes"));
    assert.isUndefined(codexHealth(key));
  }),
);
