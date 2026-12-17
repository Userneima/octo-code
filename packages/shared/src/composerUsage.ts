import {
  EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectLimitAccounts,
  collectLimitPools,
  collectProviderUsageLimits,
  displayLimitWindows,
  hubRoutes,
  instanceHubs,
  sortUsageWindows,
  usageWindowMatchesModel,
  windowLimitsModel,
  type LimitPoolWindow,
} from "./usageLimits.ts";
import { limitsNotice } from "./usageLimitsCopy.ts";

// Fork: the composer's usage allowance, shared by web and mobile. The limit resolution mirrors
// web's ThreadDetailsUsage.logic.ts (upstream owns that copy); keep the two in step on syncs.

type ComposerLimits =
  | { readonly kind: "instance"; readonly limits: ServerProviderUsageLimits }
  | { readonly kind: "pool"; readonly windows: readonly LimitPoolWindow[] };

const COMPOSER_ENVIRONMENT = EnvironmentId.make("composer-usage");

function resolveLimits(
  provider: ServerProvider,
  model: string,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ComposerLimits | null {
  const report = collectProviderUsageLimits(provider.instanceId, providers, sources, now, model);
  const fallbackOwn = provider.usageLimits;
  const fallbackWindows = fallbackOwn
    ? sortUsageWindows(provider.driver, fallbackOwn.windows)
    : undefined;
  const own =
    report?.accounts.find((entry) => entry.instanceId === provider.instanceId)?.limits ??
    (fallbackOwn && fallbackWindows !== fallbackOwn.windows
      ? { ...fallbackOwn, windows: fallbackWindows! }
      : fallbackOwn);
  if (!own) return null;
  const hubs = instanceHubs(provider, sources);
  if (limitsNotice(own) === null || hubs.length === 0) return { kind: "instance", limits: own };
  return hubPool(provider.driver, model, providers, hubs, now) ?? { kind: "instance", limits: own };
}

function hubPool(
  driver: ServerProvider["driver"],
  model: string,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
): ComposerLimits | null {
  const routes = hubRoutes(sources, driver, model);
  const routed = sources.map((source) => ({
    ...source,
    accounts: source.accounts.filter(routes),
  }));
  const readable = routed
    .flatMap((source) => source.accounts)
    .filter((account) => limitsNotice(account.usageLimits) === null);
  if (readable.length === 0) return null;
  const signedIn = providers.filter((provider) =>
    readable.some(
      (account) =>
        account.driver === provider.driver &&
        account.workspaceId === provider.auth.workspaceId &&
        account.email !== undefined &&
        account.email.toLowerCase() === provider.auth.email?.toLowerCase(),
    ),
  );
  const presentations = new Map([
    [
      COMPOSER_ENVIRONMENT,
      {
        entry: { target: { label: "" } },
        serverConfig: { providers: signedIn, usageLimitSources: routed },
      },
    ],
  ]);
  const pools = collectLimitPools(collectLimitAccounts(presentations), now);
  return pools.length > 0 ? { kind: "pool", windows: pools.flatMap(displayLimitWindows) } : null;
}

function httpQuotaWindows(
  providerInstanceId: ProviderInstanceId,
  sources: UsageLimitSourceSnapshots,
): ServerProviderUsageWindow[] {
  return sources.flatMap((source) =>
    source.kind === "http"
      ? (source.quotaAccounts ?? []).flatMap((account) =>
          account.providerInstanceId === providerInstanceId ? account.windows : [],
        )
      : [],
  );
}

function nextPoolReset(window: LimitPoolWindow, now: number) {
  const pooled = window.members.length > 1;
  return (
    window.resets.find((reset) => reset.at > now && (!pooled || reset.restoresPercent > 0)) ?? null
  );
}

/**
 * The active five-hour (`session`) and weekly (`weekly`) allowances the composer shows for this
 * model, picking the tightest non-expired window of each kind without hiding one behind the other.
 */
export function composerLimits(input: {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly now: number;
}) {
  const { model, now, providerInstanceId } = input;
  if (!model || !providerInstanceId) return { session: null, weekly: null };
  const provider = input.providers.find((entry) => entry.instanceId === providerInstanceId);
  const resolved = provider
    ? resolveLimits(provider, model, input.providers, input.sources, now)
    : null;
  const tightest = <Kind extends "session" | "weekly">(kind: Kind) => {
    const applies = (window: ServerProviderUsageWindow) =>
      window.kind === kind &&
      windowLimitsModel(window, model) &&
      usageWindowMatchesModel(provider, window, model) &&
      (!window.resetsAt || Date.parse(window.resetsAt) > now);
    const candidates = httpQuotaWindows(providerInstanceId, input.sources).filter(applies);
    if (resolved?.kind === "instance" && limitsNotice(resolved.limits) === null) {
      candidates.push(...resolved.limits.windows.filter(applies));
    }
    if (resolved?.kind === "pool") {
      for (const pool of resolved.windows) {
        if (!pool.members.every((member) => applies(member.window))) continue;
        const resetsAt = nextPoolReset(pool, now)?.member.window.resetsAt;
        candidates.push({ ...pool, ...(resetsAt ? { resetsAt } : {}) });
      }
    }
    const window = candidates.sort((a, b) => b.usedPercent - a.usedPercent)[0];
    return window ? { ...window, kind } : null;
  };
  return {
    session: tightest("session"),
    weekly: tightest("weekly"),
  };
}
