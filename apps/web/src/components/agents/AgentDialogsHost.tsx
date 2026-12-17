import { useAgentDialogStore } from "../../agents/useAgents";
import { AgentGroupDialog } from "./AgentGroupDialog";
import { AgentNeedsYouDialog } from "./AgentNeedsYouDialog";
import { AgentProfileDialog } from "./AgentProfileDialog";
import { CreateAgentDialog } from "./CreateAgentDialog";

export function AgentDialogsHost() {
  const dialog = useAgentDialogStore((state) => state.dialog);

  switch (dialog.kind) {
    case "closed":
      return null;
    case "create-agent":
      return (
        <CreateAgentDialog environmentId={dialog.environmentId} initialPresetId={dialog.presetId} />
      );
    case "profile":
      return (
        <AgentProfileDialog
          key={`${dialog.environmentId}:${dialog.agentId}:${dialog.tab}`}
          environmentId={dialog.environmentId}
          agentId={dialog.agentId}
          initialTab={dialog.tab}
        />
      );
    case "group":
      return (
        <AgentGroupDialog
          key={`${dialog.environmentId}:${dialog.groupId ?? "new"}`}
          environmentId={dialog.environmentId}
          groupId={dialog.groupId}
        />
      );
    case "needs-you":
      return <AgentNeedsYouDialog environmentId={dialog.environmentId} />;
  }
}
