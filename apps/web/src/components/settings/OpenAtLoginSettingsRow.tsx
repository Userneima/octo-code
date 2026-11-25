import type { DesktopOpenAtLoginState } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Desktop-only: registers the installed app as a macOS or Windows login item. */
export function OpenAtLoginSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const supported =
    typeof bridge?.getOpenAtLoginState === "function" &&
    typeof bridge.setOpenAtLogin === "function";
  const [state, setState] = useState<DesktopOpenAtLoginState | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the OS login-item registry lives in the desktop main process
  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    void bridge.getOpenAtLoginState!()
      .then((next) => {
        if (!cancelled) setState((current) => current ?? next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge, supported]);

  const setEnabled = async (enabled: boolean) => {
    if (!supported) return;
    setState((current) => (current === null ? null : { ...current, enabled }));
    try {
      setState(await bridge.setOpenAtLogin!(enabled));
    } catch (error) {
      setState(await bridge.getOpenAtLoginState!().catch(() => null));
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not change open at login"),
          description: error instanceof Error ? error.message : undefined,
        }),
      );
    }
  };

  return (
    <SettingsRow
      {...searchableSetting("open-at-login")}
      description={
        !supported
          ? gt("Update the desktop app to use this setting.")
          : state?.available === false
            ? gt("Works only in the installed macOS and Windows app.")
            : gt("Start T3 Code when you sign in to this computer.")
      }
      control={
        <Switch
          checked={state?.enabled === true}
          disabled={!supported || state === null || !state.available}
          onCheckedChange={(checked) => void setEnabled(Boolean(checked))}
          aria-label={gt("Open at login")}
        />
      }
    />
  );
}
