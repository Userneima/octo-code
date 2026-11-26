import {
  AuthOrchestrationOperateScope,
  EDITORS,
  EditorId,
  EnvironmentAuthorizationError,
  EnvironmentId,
} from "@t3tools/contracts";
import {
  mapAtomCommandResult,
  type AtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { parseFileUrlHref, splitFilePathPosition } from "@t3tools/shared/fileLinks";
import { safeDecodeURIComponent } from "@t3tools/shared/markdownLinks";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";
import { getLocalStorageItem, setLocalStorageItem, useLocalStorage } from "./hooks/useLocalStorage";
import { m } from "./i18n/messages";
import { shellEnvironment } from "./state/shell";
import { useAtomCommand } from "./state/use-atom-command";
import { useAtomQueryRunner } from "./state/use-atom-query-runner";
import { toastManager } from "./components/ui/toast";
import { readEnvironmentScope } from "./state/session";

const LAST_EDITOR_KEY = "t3code:last-editor";

export class PreferredEditorEnvironmentRequiredError extends Schema.TaggedError<PreferredEditorEnvironmentRequiredError>()(
  "PreferredEditorEnvironmentRequiredError",
  {
    targetPath: Schema.String,
  },
) {
  override get message(): string {
    return m(
      msg("Cannot open {targetPath} because no environment is selected.", {
        targetPath: this.targetPath,
      }),
    );
  }
}

export class PreferredEditorUnavailableError extends Schema.TaggedError<PreferredEditorUnavailableError>()(
  "PreferredEditorUnavailableError",
  {
    environmentId: EnvironmentId,
    targetPath: Schema.String,
    availableEditorIds: Schema.Array(EditorId),
  },
) {
  override get message(): string {
    return m(
      msg("No available editor can open {targetPath} in environment {environmentId}.", {
        targetPath: this.targetPath,
        environmentId: this.environmentId,
      }),
    );
  }
}

export function usePreferredEditor(availableEditors: ReadonlyArray<EditorId>) {
  const [lastEditor, setLastEditor] = useLocalStorage(LAST_EDITOR_KEY, null, EditorId);

  const effectiveEditor =
    lastEditor && availableEditors.includes(lastEditor)
      ? lastEditor
      : (EDITORS.find((editor) => availableEditors.includes(editor.id))?.id ?? null);

  return [effectiveEditor, setLastEditor] as const;
}

function resolveAndPersistPreferredEditor(availableEditors: readonly EditorId[]): EditorId | null {
  const availableEditorIds = new Set(availableEditors);
  let stored: EditorId | null = null;
  try {
    stored = getLocalStorageItem(LAST_EDITOR_KEY, EditorId);
  } catch (error) {
    console.warn("Could not read the preferred editor.", error);
  }
  if (stored && availableEditorIds.has(stored)) return stored;
  const editor = EDITORS.find((editor) => availableEditorIds.has(editor.id))?.id ?? null;
  if (editor) {
    try {
      setLocalStorageItem(LAST_EDITOR_KEY, editor, EditorId);
    } catch (error) {
      console.warn("Could not save the preferred editor.", error);
    }
  }
  return editor ?? null;
}

/** Fork: how a target outside every Obsidian vault can still be shown inside T3 Code. */
export interface OpenInEditorFallback {
  /** Opens the file in a T3 Code surface; returns false when T3 Code cannot show it. */
  readonly openInT3?: (absolutePath: string) => boolean;
}

/**
 * Fork: `shell.openInEditor` that never hands Obsidian a path outside its vaults, where it shows
 * "Vault not found" (and the default app for .md may be Obsidian itself). Outside every vault a
 * file opens in T3 Code when the caller can show it, otherwise it is revealed in Finder; a folder
 * opens in Finder. The result's `editor` is what actually opened the target.
 */
export function useOpenInEditor(options?: Parameters<typeof useAtomCommand>[1]) {
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, options);
  const lookupObsidianVault = useAtomQueryRunner(shellEnvironment.obsidianVault, {
    reportFailure: false,
    refresh: true,
  });
  const notInVault = (description: string) =>
    toastManager.add({ type: "info", title: m(msg("Not in any Obsidian vault")), description });
  const shownInFinder = () => notInVault(m(msg("Shown in Finder instead.")));
  type OpenInEditorFailure = AtomCommandFailure<Awaited<ReturnType<typeof openInEditor>>>;

  return async (
    value: Parameters<typeof openInEditor>[0],
    fallback?: OpenInEditorFallback,
  ): Promise<
    AtomCommandResult<{ readonly editor: EditorId | "t3" } | undefined, OpenInEditorFailure>
  > => {
    const { environmentId, input } = value;
    if (input.editor === "obsidian") {
      const path = input.position === undefined ? splitFilePathPosition(input.cwd).path : input.cwd;
      const vault = await lookupObsidianVault({ environmentId, input: { path } });
      if (vault._tag === "Success" && vault.value.vaultPath === null) {
        if (!vault.value.isDirectory && fallback?.openInT3?.(path)) {
          notInVault(m(msg("Opened in T3 Code instead.")));
          return AsyncResult.success({ editor: "t3" });
        }
        const result = await openInEditor({
          environmentId,
          input: {
            cwd: path,
            editor: "file-manager",
            ...(vault.value.isDirectory ? {} : { reveal: true }),
          },
        });
        if (result._tag === "Success") shownInFinder();
        return result;
      }
    }
    const result = await openInEditor(value);
    // The server makes the same check for callers that skipped it.
    if (
      result._tag === "Success" &&
      input.editor === "obsidian" &&
      result.value?.editor === "file-manager"
    ) {
      shownInFinder();
    }
    return result;
  };
}
/** Whether `useOpenInEditor` opened the target in the requested app rather than a fallback. */
export function openedInRequestedEditor(
  result: AtomCommandResult<{ readonly editor: EditorId | "t3" } | undefined, unknown>,
  editor: EditorId,
): boolean {
  return result._tag === "Success" && (result.value?.editor ?? editor) === editor;
}

export function useOpenInPreferredEditor(
  environmentId: EnvironmentId | null,
  availableEditors: readonly EditorId[],
  projectRoot?: string,
) {
  const openInEditor = useOpenInEditor({ reportFailure: false });
  type OpenInEditorError = AtomCommandFailure<Awaited<ReturnType<typeof openInEditor>>>;

  return async (
    targetPath: string,
    fallback?: OpenInEditorFallback,
  ): Promise<
    AtomCommandResult<
      EditorId,
      | OpenInEditorError
      | PreferredEditorEnvironmentRequiredError
      | PreferredEditorUnavailableError
      | EnvironmentAuthorizationError
    >
  > => {
    if (environmentId === null) {
      return AsyncResult.failure(
        Cause.fail(
          new PreferredEditorEnvironmentRequiredError({
            targetPath,
          }),
        ),
      );
    }
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            requiredScope: AuthOrchestrationOperateScope,
            message: m(msg("This connection cannot open an editor on this environment.")),
          }),
        ),
      );
    }
    const editor = resolveAndPersistPreferredEditor(availableEditors);
    if (!editor) {
      return AsyncResult.failure(
        Cause.fail(
          new PreferredEditorUnavailableError({
            environmentId,
            targetPath,
            availableEditorIds: availableEditors,
          }),
        ),
      );
    }
    const uri = /^file:\/\//iu.test(targetPath) ? parseFileUrlHref(targetPath) : null;
    const { line, column } = uri ? splitFilePathPosition("", uri.hash) : {};
    const result = await openInEditor(
      {
        environmentId,
        input: {
          cwd: uri ? safeDecodeURIComponent(uri.path) : targetPath,
          ...(uri ? { position: { line, column } } : {}),
          editor,
          ...(projectRoot ? { projectRoot } : {}),
        },
      },
      fallback,
    );
    return mapAtomCommandResult(result, () => editor);
  };
}
