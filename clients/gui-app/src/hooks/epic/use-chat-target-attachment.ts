import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  isAttachEnvironmentUnsupported,
  toastAttachEnvironmentNeedsOwnHost,
  useEpicAttachEnvironment,
  useEpicAttachmentClient,
} from "@/hooks/epic/use-epic-attach-environment-mutation";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";

/** A share grants the team access, but its computer needs the task attached
 * to its environment before it can create a chat. A computer already serving
 * this task has that attachment. */
export function useChatTargetAttachment(
  epicId: string,
  targetHostId: string | null,
  surface: "modal" | "fork",
): ((current: () => boolean) => Promise<boolean>) | null {
  const serving = useEpicSessionHostClient();
  const sessionHostId = useEpicSessionHostId();
  const servingTeamId = useHostOwnerTeamId(
    serving?.getActiveHostId() ?? sessionHostId,
  );
  const teamId = useHostOwnerTeamId(targetHostId);
  const client = useEpicAttachmentClient(serving);
  const attach = useEpicAttachEnvironment(client, surface);
  const takeOperation = useEnvironmentCloud();
  if (teamId === null || teamId === servingTeamId) return null;
  return async (current) => {
    if (!current()) return false;
    if (client === null) {
      toastAttachEnvironmentNeedsOwnHost();
      return false;
    }
    const operation = takeOperation?.() ?? null;
    try {
      await attach.mutateAsync({ epicId, teamId, operation });
    } catch (error) {
      // Older computers do not prepare attachments. Keep the fork dialog's
      // compatibility path, but never continue after a refusal.
      if (!isAttachEnvironmentUnsupported(error)) return false;
    }
    return operation?.onOriginSignIn() === true && current();
  };
}
