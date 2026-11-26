import type { EnvironmentId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";

import { environmentSession } from "~/state/session";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { canUpdateServer, ServerUpdateAction, ServerUpdateProgress } from "../ServerUpdateAction";
import { SettingsRow } from "./settingsLayout";

const isForkBuild = (version: string | undefined) =>
  version !== undefined && /-fork\.\d+$/.test(version);

/** Private fork builds: offers a newer fork build already built on the server's machine. */
export function ForkLocalBuildRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const serverVersion = useServerConfigs().get(environmentId)?.environment.serverVersion;
  const canUpdate = useAtomValue(
    environmentSession.sessionStateAtom(environmentId),
    canUpdateServer,
  );
  if (!isForkBuild(serverVersion) || !canUpdate) return null;
  return <ForkLocalBuildOffer environmentId={environmentId} />;
}

function ForkLocalBuildOffer({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { data } = useEnvironmentQuery(
    serverEnvironment.forkLocalBuild({ environmentId, input: {} }),
  );
  const updateState = useAtomValue(serverEnvironment.updateStateAtom(environmentId));
  if (data === null || data === undefined) return null;
  const build = data.version.slice(data.version.lastIndexOf("-") + 1);
  return (
    <SettingsRow
      title={gt("Local build {build}", { build })}
      description={
        updateState.status !== "idle" ? (
          <ServerUpdateProgress state={updateState} />
        ) : (
          gt(
            "Built on this machine. Installing restarts only the server; running threads continue afterwards.",
          )
        )
      }
      control={
        <ServerUpdateAction
          environmentId={environmentId}
          serverLabel={gt("Local server")}
          selfUpdate="boot-service"
          targetVersion={data.version}
          label={gt("Install {build}", { build })}
          size="sm"
        />
      }
    />
  );
}
