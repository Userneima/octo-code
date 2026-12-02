import { useState } from "react";
import { useGT } from "gt-react";

import { requestConfirmDialog } from "~/confirmDialog";
import { pushClientSettingsSnapshotToHost } from "~/hooks/useSettings";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

/**
 * Fork: browsers on one host share their interface settings, but only after someone presses
 * this. A browser that joins a host with no shared copy keeps its own settings instead of
 * overwriting everyone else's with whatever it happened to have.
 */
export function ShareBrowserSettingsRow() {
  const gt = useGT();
  const [sharing, setSharing] = useState(false);

  const share = async () => {
    const confirmed = await requestConfirmDialog(
      [
        gt("Use this browser's settings for the other browsers?"),
        gt("This replaces the interface settings of every browser connected to this host."),
      ].join("\n"),
    );
    if (confirmed !== true) return;
    setSharing(true);
    const saved = await pushClientSettingsSnapshotToHost();
    setSharing(false);
    toastManager.add(
      saved
        ? stackedThreadToast({
            type: "success",
            title: gt("Settings shared"),
            description: gt("Every browser connected to this host now uses them."),
          })
        : stackedThreadToast({
            type: "error",
            title: gt("Settings not saved"),
            description: gt("Connect to the host and try again."),
          }),
    );
  };

  return (
    <SettingsSection id="browser-settings" title={gt("This browser")}>
      <SettingsRow
        title={gt("Shared settings")}
        description={gt("Replaces the interface settings of every browser connected to this host.")}
        control={
          <Button size="sm" variant="outline" disabled={sharing} onClick={() => void share()}>
            {sharing ? gt("Syncing…") : gt("Sync this browser's settings to other browsers")}
          </Button>
        }
      />
    </SettingsSection>
  );
}
