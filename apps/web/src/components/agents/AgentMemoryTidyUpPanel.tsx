import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type {
  AgentFilesSnapshot,
  AgentMemoryTidyUp,
  AgentMemoryTidyUpSchedule,
  AgentProfile,
  EnvironmentId,
} from "@t3tools/contracts";
import { plural, part, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

/** Overnight tidying of MEMORY.md: how often it runs, what the last one moved, and its undo. */
export function AgentMemoryTidyUpPanel({
  environmentId,
  agent,
  tidyUp,
  tidied,
  memoryDirty,
  onMemoryChanged,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: AgentProfile;
  readonly tidyUp: AgentMemoryTidyUp | undefined;
  /** The moved lines, as read with the files. */
  readonly tidied: NonNullable<AgentFilesSnapshot["tidied"]> | null;
  /** An unsaved edit of MEMORY.md, which a tidy-up would conflict with. */
  readonly memoryDirty: boolean;
  readonly onMemoryChanged: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canUpdate = useAtomValue(serverEnvironment.updateAgent.permissionAtom(environmentId));
  const canTidy = useAtomValue(serverEnvironment.tidyAgentMemory.permissionAtom(environmentId));
  const updateAgent = useAtomCommand(serverEnvironment.updateAgent, { reportFailure: false });
  const tidyMemory = useAtomCommand(serverEnvironment.tidyAgentMemory, { reportFailure: false });
  const [busy, setBusy] = useState<"schedule" | "run" | "undo" | null>(null);
  const [notice, setNotice] = useState<{ readonly text: string; readonly failed: boolean } | null>(
    null,
  );
  const schedule = agent.memoryTidyUp ?? "nightly";
  const last = tidyUp?.last ?? null;
  const failure = tidyUp?.failure ?? null;

  const setSchedule = async (memoryTidyUp: AgentMemoryTidyUpSchedule) => {
    setBusy("schedule");
    setNotice(null);
    const result = await updateAgent({ environmentId, input: { agentId: agent.id, memoryTidyUp } });
    setBusy(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setNotice({
        text: error instanceof Error ? error.message : gt`Could not update agent.`,
        failed: true,
      });
    }
  };

  const tidy = async (action: "run" | "undo") => {
    setBusy(action);
    setNotice(null);
    const result = await tidyMemory({ environmentId, input: { agentId: agent.id, action } });
    setBusy(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      setNotice({
        text: error instanceof Error ? error.message : gt`Could not tidy the memory.`,
        failed: true,
      });
      return;
    }
    const count = result.value.changedLines;
    if (count > 0) onMemoryChanged();
    else if (action === "run") setNotice({ text: gt`Nothing to tidy right now.`, failed: false });
  };

  return (
    <div className="grid gap-2.5 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">
          <T>Memory tidy-up</T>
        </span>
        <div className="flex items-center gap-2">
          <ToggleGroup
            variant="segmented"
            aria-label={gt`How often to tidy the memory`}
            disabled={!canUpdate || busy !== null}
            value={[schedule]}
            onValueChange={(values) => {
              const next = values[0];
              if (next === "nightly" || next === "weekly" || next === "off") {
                void setSchedule(next);
              }
            }}
          >
            <Toggle value="nightly">
              <T context="setting">Nightly</T>
            </Toggle>
            <Toggle value="weekly">
              <T>Weekly</T>
            </Toggle>
            <Toggle value="off">
              <T context="setting">Off</T>
            </Toggle>
          </ToggleGroup>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canTidy || busy !== null || memoryDirty}
            onClick={() => void tidy("run")}
          >
            {busy === "run" ? <Spinner size="sm" /> : null}
            <T>Tidy now</T>
          </Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        <T>
          Moves outdated dated notes out of MEMORY.md into this agent&apos;s memory folder so every
          chat starts with less. Your rules and preferences stay. Uses the text generation model.
        </T>
      </p>
      {notice !== null ? (
        <p
          role={notice.failed ? "alert" : "status"}
          className={notice.failed ? "text-sm text-destructive" : "text-xs text-muted-foreground"}
        >
          {notice.text}
        </p>
      ) : null}
      {failure !== null ? (
        <p role="status" className="text-sm text-destructive">
          {failure.turnedOff
            ? gt`Turned off after repeated failures: ${{ error: failure.message }}`
            : gt`The last overnight tidy-up failed: ${{ error: failure.message }}`}
        </p>
      ) : null}
      {last !== null && last.movedLines > 0 ? (
        <div className="grid gap-1.5 rounded-lg border px-3 py-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground">
              {gt`${plural(
                { count: last.movedLines },
                {
                  one: part`Moved ${{ count: last.movedLines }} line`,
                  other: part`Moved ${{ count: last.movedLines }} lines`,
                },
              )} · ${{ time: formatRelativeTimeLabel(last.finishedAt, undefined, messages) }}`}
            </span>
            {last.undone ? (
              <span className="text-muted-foreground">
                <T>Undone</T>
              </span>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={!canTidy || busy !== null || memoryDirty}
                onClick={() => void tidy("undo")}
              >
                {busy === "undo" ? <Spinner size="xs" /> : null}
                <T context="verb">Undo</T>
              </Button>
            )}
          </div>
          <ul className="grid max-h-32 gap-0.5 overflow-y-auto text-muted-foreground">
            {(tidied?.id === last.id ? tidied.lines : []).map((line) => (
              <li key={line} className="wrap-break-word">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
