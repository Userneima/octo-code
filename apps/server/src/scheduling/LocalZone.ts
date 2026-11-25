// @effect-diagnostics nodeBuiltinImport:off -- a synchronous readlink keeps every "now" read free of service requirements.
import * as NodeFS from "node:fs";

import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/**
 * The machine's zone right now. Node reads the system zone once at startup, so a
 * long-running server kept the old zone after the user changed it (or the Mac moved
 * zones) and computed "10:00" in the old one. `TZ` is honoured live by Node; otherwise
 * read where `/etc/localtime` points, as macOS and most Linux systems keep it current.
 */
export function currentLocalZone(): DateTime.TimeZone {
  const fromEnv = process.env.TZ?.trim();
  if (fromEnv) return DateTime.zoneMakeLocal();
  try {
    const target = NodeFS.readlinkSync("/etc/localtime");
    const zoneId = /zoneinfo\/(.+)$/.exec(target)?.[1];
    if (zoneId !== undefined) {
      const zone = DateTime.zoneMakeNamed(zoneId);
      if (Option.isSome(zone)) return zone.value;
    }
  } catch {
    // Windows, or no symlink: fall back to what the runtime detected.
  }
  return DateTime.zoneMakeLocal();
}

/** Now, in the machine's current zone. */
export const localNow = Effect.suspend(() =>
  DateTime.nowInCurrentZone.pipe(DateTime.withCurrentZone(currentLocalZone())),
);
