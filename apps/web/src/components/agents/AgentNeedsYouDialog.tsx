import type { EnvironmentId } from "@t3tools/contracts";
import { agentNeeds, type AgentAttentionKind } from "@t3tools/client-runtime/state/agents";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { BellRingIcon, CheckCircle2Icon, ExternalLinkIcon } from "lucide-react";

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
  const needs = environmentId === null ? [] : agentNeeds(environmentId, snapshot, threads);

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
            <T>
              Chats waiting for your approval, answer, plan review, or error recovery, and items
              that need your decision.
            </T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {needs.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
              <CheckCircle2Icon className="size-6 text-success" />
              <T>All agents are caught up. Nothing needs your attention right now.</T>
            </div>
          ) : (
            <div className="grid gap-1.5">
              {needs.map((need) => {
                const { agent } = need;
                const threadId = need.type === "chat" ? need.thread.id : need.threadId;
                const failed = need.type === "chat" && need.kind === "error";
                const isHome = need.type === "chat" && threadId === agent.threadId;
                return (
                  <button
                    key={need.type === "chat" ? threadId : `${agent.id}:${need.item.number}`}
                    type="button"
                    onClick={() => {
                      if (environmentId === null) return;
                      closeAgentDialog();
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
                      });
                    }}
                    className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/70 px-3 py-2.5 text-left transition-colors hover:bg-accent/60 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <AgentAvatar icon={agent.icon} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {need.type === "item"
                          ? need.item.title
                          : isHome
                            ? agent.name
                            : need.thread.title}
                      </span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">
                        {need.type === "item"
                          ? `${agent.name} · ${need.item.note}`
                          : isHome
                            ? `@${agent.handle}${agent.bio ? ` · ${agent.bio}` : ""}`
                            : agent.name}
                      </span>
                    </span>
                    <Badge size="sm" variant={failed ? "error" : "warning"}>
                      {need.type === "chat" ? attentionLabel(need.kind) : gt`Your decision`}
                    </Badge>
                    <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  </button>
                );
              })}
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
