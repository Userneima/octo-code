// The OS login-item registry is the single source of truth, so nothing is persisted locally.
import { DesktopOpenAtLoginStateSchema, type DesktopOpenAtLoginState } from "@t3tools/contracts";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

// Electron registers login items only on macOS and Windows; elsewhere the call is a no-op.
// Unpackaged builds would register the bare Electron binary, so they stay unavailable too.
const readState = Effect.fn("desktop.ipc.openAtLogin.readState")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const available =
    environment.isPackaged &&
    (environment.platform === "darwin" || environment.platform === "win32");
  return {
    enabled: available && Electron.app.getLoginItemSettings().openAtLogin,
    available,
  } satisfies DesktopOpenAtLoginState;
});

export const getOpenAtLoginState = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_OPEN_AT_LOGIN_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopOpenAtLoginStateSchema,
  handler: readState,
});

export const setOpenAtLogin = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_OPEN_AT_LOGIN_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopOpenAtLoginStateSchema,
  handler: Effect.fn("desktop.ipc.openAtLogin.set")(function* (enabled) {
    const state = yield* readState();
    if (state.available) Electron.app.setLoginItemSettings({ openAtLogin: enabled });
    return yield* readState();
  }),
});
