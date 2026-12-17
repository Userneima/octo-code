import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
  UsageLimitSourceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { composerLimits } from "@t3tools/shared/composerUsage";
import { poolSources, resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

const unsupported: ServerProviderUsageLimits = {
  checkedAt,
  windows: [],
  unavailable: { reason: "unsupported" },
};

function claudeInstance(usageLimits: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
      type: "customEndpoint",
      label: "Custom API endpoint",
      endpoint: "http://127.0.0.1:8317",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits,
  };
}

interface HubAccountInput {
  readonly id: string;
  readonly driver?: ProviderDriverKind;
  readonly models?: readonly string[];
  readonly limits: ServerProviderUsageLimits;
}

function hub(
  label: string,
  accounts: readonly HubAccountInput[],
  origin = "http://127.0.0.1:8317",
): UsageLimitSourceSnapshot {
  return {
    id: UsageLimitSourceId.make(label),
    kind: "cliproxy",
    label,
    origin,
    checkedAt,
    accounts: accounts.map((account) => ({
      id: account.id,
      driver: account.driver ?? claude,
      ...(account.models ? { models: account.models } : {}),
      usageLimits: account.limits,
    })),
  };
}

function shown(
  own: ServerProviderUsageLimits,
  sources: readonly UsageLimitSourceSnapshot[],
  model: string | null,
) {
  const resolved = resolveThreadDetailsLimits(
    instanceId,
    model,
    [claudeInstance(own)],
    sources,
    now,
  );
  if (resolved?.kind !== "pool") return resolved;
  return {
    kind: resolved.kind,
    rows: resolved.windows.map((window) => ({
      label: window.label,
      left: window.remainingPercent,
      accounts: window.members.length,
      from: poolSources(window),
    })),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("pools only the accounts the hub routes the model to, even of another driver", () => {
    const sources = [
      hub("Hub", [
        { id: "a.json", models: ["claude-opus-5-5"], limits: limitsAt(10) },
        { id: "c.json", driver: codex, models: ["gpt-5.6-sol"], limits: limitsAt(30) },
      ]),
    ];
    expect(shown(unsupported, sources, "gpt-5.6-sol[1m]")).toEqual({
      kind: "pool",
      rows: [{ label: "Session", left: 70, accounts: 1, from: { hubs: ["Hub"], signedIn: false } }],
    });
  });
});

it("shows both active five-hour and weekly allowances when known across drivers", () => {
  const weekly = { id: "seven_day", label: "Weekly", kind: "weekly", usedPercent: 25 } as const;
  const weeklyWindows = [
    weekly,
    { ...weekly, id: "seven_day_opus", usedPercent: 82 },
    { ...weekly, id: "expired", usedPercent: 100, resetsAt: checkedAt },
    { ...weekly, id: "other", usedPercent: 95, modelIds: ["other"] },
  ];
  const limitsFor = (model: string, provider: ServerProvider) =>
    composerLimits({
      providerInstanceId: provider.instanceId,
      model,
      providers: [provider],
      sources: [],
      now,
    });
  const withSession = { checkedAt, windows: [...limitsAt(40).windows, ...weeklyWindows] };
  expect(limitsFor("claude-opus-4-6", claudeInstance(withSession))).toMatchObject({
    session: { kind: "session", usedPercent: 40 },
    weekly: { kind: "weekly", usedPercent: 82 },
  });
  expect(limitsFor("claude-sonnet-4-6", claudeInstance(withSession))).toMatchObject({
    session: { kind: "session", usedPercent: 40 },
    weekly: { kind: "weekly", usedPercent: 25 },
  });
  const weeklyOnly = { checkedAt, windows: weeklyWindows };
  expect(limitsFor("claude-opus-4-6", claudeInstance(weeklyOnly))).toMatchObject({
    session: null,
    weekly: { kind: "weekly", usedPercent: 82 },
  });
  expect(limitsFor("claude-sonnet-4-6", claudeInstance(limitsAt(40)))).toMatchObject({
    session: { kind: "session", usedPercent: 40 },
    weekly: null,
  });
  expect(limitsFor("gpt-5.6-sol", { ...claudeInstance(withSession), driver: codex })).toMatchObject(
    {
      session: { kind: "session", usedPercent: 40 },
      weekly: { kind: "weekly", usedPercent: 25 },
    },
  );
  expect(
    composerLimits({ providerInstanceId: null, model: "x", providers: [], sources: [], now }),
  ).toEqual({ session: null, weekly: null });
});

it("separates Antigravity model families and OpenCode Go subscriptions for both kinds", () => {
  const limits = {
    checkedAt,
    windows: [
      { id: "gemini-5h", kind: "session" as const, label: "gemini-5h", usedPercent: 15 },
      { id: "gemini-weekly", kind: "weekly" as const, label: "gemini-weekly", usedPercent: 20 },
      { id: "3p-5h", kind: "session" as const, label: "3p-5h", usedPercent: 80 },
      { id: "3p-weekly", kind: "weekly" as const, label: "3p-weekly", usedPercent: 90 },
    ],
  };
  const limitsFor = (model: string, provider: ServerProvider) =>
    composerLimits({
      providerInstanceId: provider.instanceId,
      model,
      providers: [provider],
      sources: [],
      now,
    });
  const provider = { ...claudeInstance(limits), driver: ProviderDriverKind.make("antigravity") };
  expect(limitsFor("gemini-pro", provider)).toMatchObject({
    session: { kind: "session", usedPercent: 15 },
    weekly: { kind: "weekly", usedPercent: 20 },
  });
  const go = {
    checkedAt,
    windows: [{ id: "go_weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 90 }],
  };
  expect(
    limitsFor("opencode/big-pickle", {
      ...claudeInstance(go),
      driver: ProviderDriverKind.make("opencode"),
    }),
  ).toEqual({ session: null, weekly: null });
});
