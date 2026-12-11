import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type EnvironmentId,
  type ProviderRuntimeModeLimit,
  type RuntimeMode,
} from "@t3tools/contracts";

import { desktopLocalBackendId, isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isLoopbackHostname } from "~/environments/primary/target";

export type FolderDropTarget = "local" | "remote" | { readonly wslBackendId: string };

export function folderDropTarget(input: {
  localEnvironmentDisabled: boolean;
  environmentId: EnvironmentId;
  primaryEnvironmentId: EnvironmentId | null;
  hostEnvironmentId?: string | null;
  connection: Pick<PreparedConnection, "target" | "httpBaseUrl"> | null;
  isDesktopRenderer: boolean;
  primaryRunsInWsl: boolean;
}): FolderDropTarget {
  if (
    !input.localEnvironmentDisabled &&
    input.primaryEnvironmentId !== null &&
    input.environmentId === input.primaryEnvironmentId
  ) {
    return input.primaryRunsInWsl ? { wslBackendId: PRIMARY_LOCAL_ENVIRONMENT_ID } : "local";
  }
  if (!input.isDesktopRenderer) return "remote";
  if (input.connection !== null) {
    const backendId = desktopLocalBackendId(input.connection.target);
    if (backendId?.startsWith("wsl:")) return { wslBackendId: backendId };
  }
  if (input.hostEnvironmentId != null && input.environmentId === input.hostEnvironmentId) {
    return "local";
  }
  if (input.connection === null) return "remote";
  return isSavedLoopbackConnection(input.connection) ? "local" : "remote";
}

// A direct saved connection to loopback shares the desktop's filesystem; SSH forwards do not.
function isSavedLoopbackConnection({
  target,
  httpBaseUrl,
}: Pick<PreparedConnection, "target" | "httpBaseUrl">): boolean {
  if (target._tag !== "BearerConnectionTarget" || isDesktopLocalConnectionTarget(target)) {
    return false;
  }
  try {
    return isLoopbackHostname(new URL(httpBaseUrl).hostname);
  } catch {
    return false;
  }
}

export function resolveLocalFilePath(
  file: File,
  getPathForFile: ((file: File) => string) | undefined,
): string | null {
  const path = getPathForFile?.(file);
  return typeof path === "string" && path.length > 0 ? path : null;
}

export function canFallbackLocalFileToPath(input: {
  readonly runtimeMode: RuntimeMode;
  readonly runtimeModeCeilingDenial: string | undefined;
  readonly runtimeModeLimits: ReadonlyArray<ProviderRuntimeModeLimit>;
  readonly canInsertComposerText: boolean;
  readonly target: FolderDropTarget;
}): boolean {
  return (
    input.target !== "remote" &&
    input.canInsertComposerText &&
    input.runtimeMode === "full-access" &&
    input.runtimeModeCeilingDenial === undefined &&
    !input.runtimeModeLimits.some((limit) => limit.mode === "full-access")
  );
}

// A browser never reveals where a dropped file lives, so the server checks the usual drop sources.
const LOCAL_FILE_LOOKUP_FOLDERS = ["Downloads", "Desktop", "Movies", "Documents", "Pictures", ""];

export function localFileLookupCandidates(homePath: string, fileName: string): string[] {
  if (fileName.length === 0 || /[\\/]/.test(fileName)) return [];
  const separator = homePath.includes("/") ? "/" : "\\";
  const home = homePath.endsWith(separator) ? homePath.slice(0, -1) : homePath;
  return LOCAL_FILE_LOOKUP_FOLDERS.map((folder) =>
    [home, folder, fileName].filter(Boolean).join(separator),
  );
}

/** The one candidate whose size matches; two matches are ambiguous and yield null. */
export function pickLocalFileLookupMatch(
  candidates: ReadonlyArray<string>,
  entries: ReadonlyArray<{ readonly kind: string; readonly byteLength?: number } | null>,
  sizeBytes: number,
): string | null {
  const matches = candidates.filter((_, index) => {
    const entry = entries[index];
    return entry?.kind === "file" && entry.byteLength === sizeBytes;
  });
  return matches.length === 1 ? matches[0]! : null;
}
