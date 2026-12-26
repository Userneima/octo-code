import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { filePreviewKind, type FilePreviewKind } from "@t3tools/shared/filePreview";

import { useRemoteOpenResolution } from "./remoteOpen";
import { useEnvironmentScope } from "./state/session";
import { shellEnvironment } from "./state/shell";
import { useAtomCommand } from "./state/use-atom-command";

const DOCUMENT_KINDS: ReadonlySet<FilePreviewKind> = new Set([
  "image",
  "video",
  "audio",
  "pdf",
  "html",
  "docx",
  "xlsx",
  "pptx",
  "odt",
  "ods",
  "odp",
  "rtf",
  "epub",
]);
const DOCUMENT_EXTENSION = /\.(?:md|markdown|txt|csv|tsv|doc|xls|ppt|pages|numbers)$/i;

/**
 * Fork: whether a plain click opens this file in the system default app. This is an allowlist
 * because the default app for a script, installer, or archive runs or unpacks it.
 */
export function opensInDefaultApp(path: string): boolean {
  return DOCUMENT_EXTENSION.test(path) || DOCUMENT_KINDS.has(filePreviewKind({ name: path }));
}

/**
 * Fork: opens a file in the system default app, or null when the file is on another machine.
 * Resolves to false when the caller should show the file in T3 Code instead.
 */
export function useOpenInDefaultApp(environmentId: EnvironmentId | null) {
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  if (
    environmentId === null ||
    !canOperateHost ||
    !remoteOpen.isResolved ||
    remoteOpen.state.mode !== "local-exec"
  ) {
    return null;
  }
  return async (absolutePath: string): Promise<boolean> => {
    const result = await openInEditor({
      environmentId,
      input: { cwd: absolutePath, editor: "file-manager" },
    });
    return result._tag === "Success";
  };
}
