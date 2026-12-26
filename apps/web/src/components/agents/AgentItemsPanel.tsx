import { useAtomValue } from "@effect/atom-react";
import { AGENT_ITEM_STATUS_LABELS } from "@t3tools/client-runtime/state/agents";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AGENT_ITEM_TITLE_MAX_LENGTH,
  type AgentItem,
  type AgentProfile,
  type AgentSaveItemInput,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { compareAgentItems, isOpenAgentItem } from "@t3tools/shared/agentChats";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { closeAgentDialog } from "../../agents/useAgents";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** What the agent owes the user. The agent keeps these up to date; the user can add and close them. */
export function AgentItemsPanel({
  environmentId,
  agent,
  items,
  chatIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: AgentProfile;
  readonly items: ReadonlyArray<AgentItem>;
  /** The agent's chats that can be opened. */
  readonly chatIds: ReadonlySet<ThreadId>;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigate = useNavigate();
  const canSave = useAtomValue(serverEnvironment.saveAgentItem.permissionAtom(environmentId));
  const saveItem = useAtomCommand(serverEnvironment.saveAgentItem, { reportFailure: false });
  const [titleDraft, setTitleDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sorted = items.filter((item) => item.agentId === agent.id).toSorted(compareAgentItems);

  const save = async (input: Omit<AgentSaveItemInput, "agentId">) => {
    setSaving(true);
    setError(null);
    const result = await saveItem({ environmentId, input: { ...input, agentId: agent.id } });
    setSaving(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const err = squashAtomCommandFailure(result);
      setError(err instanceof Error ? err.message : gt`Could not save the item.`);
    }
    return false;
  };

  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">
        <T>
          Work this agent is following for you. All of its chats see this list, and the agent
          updates it as things move.
        </T>
      </p>

      {canSave ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const title = titleDraft.trim();
            if (title.length === 0 || saving) return;
            void save({ title }).then((saved) => {
              if (saved) setTitleDraft("");
            });
          }}
        >
          <Input
            size="sm"
            maxLength={AGENT_ITEM_TITLE_MAX_LENGTH}
            aria-label={gt`New item`}
            placeholder={gt`Add something for this agent to follow`}
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={saving || titleDraft.trim().length === 0}
          >
            <PlusIcon className="size-3.5" />
            <T>Add</T>
          </Button>
        </form>
      ) : null}

      {error !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {sorted.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          <T>Nothing to follow yet.</T>
        </p>
      ) : (
        <ul className="grid gap-1.5">
          {sorted.map((item) => {
            const open = isOpenAgentItem(item);
            // The chat it came from may be archived by now.
            const threadId =
              item.threadId === null || chatIds.has(item.threadId) ? item.threadId : agent.threadId;
            return (
              <li key={item.number} className="grid gap-1 rounded-lg border px-3 py-2 text-xs">
                <div className="flex items-start gap-2">
                  <span
                    className={
                      open
                        ? "min-w-0 flex-1 text-sm font-medium text-foreground"
                        : "min-w-0 flex-1 text-sm text-muted-foreground"
                    }
                  >
                    {item.title}
                  </span>
                  <Badge size="sm" variant={item.status === "needs_you" ? "warning" : "secondary"}>
                    {resolve(AGENT_ITEM_STATUS_LABELS[item.status])}
                  </Badge>
                </div>
                {item.note ? <p className="text-foreground/85">{item.note}</p> : null}
                {open && item.description ? (
                  <p className="text-muted-foreground">{item.description}</p>
                ) : null}
                {open && item.doneMeans ? (
                  <p className="text-muted-foreground">
                    {gt`Done when: ${{ condition: item.doneMeans }}`}
                  </p>
                ) : null}
                <div className="-ms-2 flex flex-wrap items-center gap-1">
                  {threadId !== null ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        closeAgentDialog();
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
                        });
                      }}
                    >
                      <ExternalLinkIcon className="size-3.5" />
                      <T>Open chat</T>
                    </Button>
                  ) : null}
                  {canSave && open ? (
                    <>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={saving}
                        onClick={() => void save({ number: item.number, status: "done" })}
                      >
                        <T>Mark done</T>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={saving}
                        onClick={() => void save({ number: item.number, status: "canceled" })}
                      >
                        <T>Drop it</T>
                      </Button>
                    </>
                  ) : canSave ? (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={saving}
                      onClick={() => void save({ number: item.number, status: "planned" })}
                    >
                      <T>Reopen</T>
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
