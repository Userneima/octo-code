import type { AgentProfile, EnvironmentId } from "@t3tools/contracts";
import { T, useMessages } from "gt-react";
import { BotIcon, FileTextIcon, NotebookPenIcon, Settings2Icon } from "lucide-react";

import { resolvePresetStarters } from "../../agents/agentLogic";
import { openAgentProfileDialog } from "../../agents/useAgents";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { AgentAvatar } from "./AgentIcon";

const SOUL_LABEL = "SOUL.md";
const MEMORY_LABEL = "MEMORY.md";

export function AgentHomeHero({
  environmentId,
  agent,
  isHomeChat,
  bottomInset,
  onUseStarter,
}: {
  readonly environmentId: EnvironmentId;
  readonly agent: AgentProfile;
  readonly isHomeChat: boolean;
  readonly bottomInset: number;
  readonly onUseStarter: (prompt: string) => void;
}) {
  const resolve = useMessages();
  const starters = isHomeChat
    ? resolvePresetStarters(agent.presetId, agent.onboardingPending, resolve)
    : [];

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)"
      style={{ paddingBottom: bottomInset }}
    >
      <div className="pointer-events-auto mx-auto flex w-full max-w-xl flex-col items-center gap-4 px-4 text-center">
        <AgentAvatar icon={agent.icon} size="lg" />

        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">{agent.name}</h1>
            <Badge size="sm" variant="secondary">
              {`@${agent.handle}`}
            </Badge>
          </div>
          {agent.bio ? <p className="max-w-md text-sm text-muted-foreground">{agent.bio}</p> : null}
        </div>

        {!isHomeChat ? (
          <p className="max-w-md text-xs text-muted-foreground">
            <T>
              A separate chat for one topic. It shares SOUL.md, MEMORY.md and items with the home
              chat, and starts without its conversation.
            </T>
          </p>
        ) : agent.onboardingPending ? (
          <div className="flex max-w-md items-start gap-2 rounded-xl border border-primary/25 bg-primary/6 px-3.5 py-2.5 text-left text-xs text-foreground">
            <BotIcon className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>
              <T>
                Ready to start: tell me what we should work on first. I&apos;ll help with one small
                step and write my own SOUL.md so I remember how you work.
              </T>
            </span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => openAgentProfileDialog(environmentId, agent.id, "soul")}
          >
            <FileTextIcon className="size-3.5" />
            <span>{SOUL_LABEL}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => openAgentProfileDialog(environmentId, agent.id, "memory")}
          >
            <NotebookPenIcon className="size-3.5" />
            <span>{MEMORY_LABEL}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => openAgentProfileDialog(environmentId, agent.id, "settings")}
          >
            <Settings2Icon className="size-3.5" />
            <T>Settings</T>
          </Button>
        </div>

        <div className="grid w-full max-w-lg gap-1.5 pt-1">
          {starters.map((starter) => (
            <button
              key={starter}
              type="button"
              onClick={() => onUseStarter(starter)}
              className="cursor-pointer rounded-lg border border-border/70 bg-card/50 px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent/60 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {starter}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
