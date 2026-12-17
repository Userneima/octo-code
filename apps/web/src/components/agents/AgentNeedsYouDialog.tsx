import type { EnvironmentId } from "@t3tools/contracts";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { BellRingIcon, CheckCircle2Icon, ExternalLinkIcon } from "lucide-react";

import { agentAttentionKind, type AgentAttentionKind } from "../../agents/agentLogic";
import {
  closeAgentDialog,
  useAgentsSnapshot,
  usePrimaryAgentsEnvironmentId,
} from "../../agents/useAgents";
import { useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { AgentAvatar } from "./AgentIcon";

export function AgentNeedsYouDialog({
  environmentId: requestedEnvironmentId,
}: {
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const primaryEnvironmentId = usePrimaryAgentsEnvironmentId();
  const environmentId = requestedEnvironmentId ?? primaryEnvironmentId;
  const { snapshot } = useAgentsSnapshot(environmentId);
  const threads = useVisibleThreadShells();
  const threadByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );

  const items =
    environmentId === null
      ? []
      : snapshot.agents
          .map((agent) => {
            const key = scopedThreadKey(scopeThreadRef(environmentId, agent.threadId));
            const thread = threadByKey.get(key);
            const attention = agentAttentionKind(thread);
            return attention !== null ? { agent, attention } : null;
          })
          .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const attentionLabel = (kind: AgentAttentionKind) => {
    switch (kind) {
      case "approval":
        return gt`Approval needed`;
      case "question":
        return gt`Question waiting`;
      case "plan":
        return gt`Review plan`;
      case "error":
        return gt`Run failed`;
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && closeAgentDialog()}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <BellRingIcon className="size-5 text-warning" />
              <T>Needs you</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>Agents waiting for your approval, answer, plan review, or error recovery.</T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
              <CheckCircle2Icon className="size-6 text-success" />
              <T>All agents are caught up. Nothing needs your attention right now.</T>
            </div>
          ) : (
            <div className="grid gap-1.5">
              {items.map(({ agent, attention }) => (
                <button
                  key={agent.id}
                  type="button"
                  onClick={() => {
                    if (environmentId === null) return;
                    closeAgentDialog();
                    void navigate({
                      to: "/$environmentId/$threadId",
                      params: buildThreadRouteParams(scopeThreadRef(environmentId, agent.threadId)),
                    });
                  }}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <AgentAvatar icon={agent.icon} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {agent.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {`@${agent.handle}`}
                      {agent.bio ? ` · ${agent.bio}` : ""}
                    </span>
                  </span>
                  <Badge size="sm" variant={attention === "error" ? "error" : "warning"}>
                    {attentionLabel(attention)}
                  </Badge>
                  <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => closeAgentDialog()}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
