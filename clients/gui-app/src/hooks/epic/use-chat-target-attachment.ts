import { toast } from "sonner";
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
import { hostOwnerChanged, type HostOwnerRead } from "@/lib/host/host-owner";

/** A share grants the team access, but its computer needs the task attached
 * to its environment before it can create a chat. A computer already serving
 * this task has that attachment. Nothing more is sent once the computer has
 * another owner than `hostOwner`, the message's at its press. */
export function useChatTargetAttachment(
  epicId: string,
  targetHostId: string | null,
  surface: "modal" | "fork",
):
  | ((
      current: () => boolean,
      hostOwner: HostOwnerRead | null,
    ) => Promise<boolean>)
  | null {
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
  return async (current, hostOwner) => {
    const ownerKept = () =>
      targetHostId === null || !hostOwnerChanged(hostOwner, targetHostId);
    if (!current() || !ownerKept()) return false;
    if (client === null) {
      toastAttachEnvironmentNeedsOwnHost();
      return false;
    }
    const origin = takeOperation?.() ?? null;
    // The host dial and reply, directory read and attachment POST have
    // separate budgets. The desktop bridge carrying them can lose a reply.
    const deadline = Promise.withResolvers<false>();
    let expired = false;
    const timer = window.setTimeout(() => {
      expired = true;
      deadline.resolve(false);
    }, 120_000);
    const operation =
      origin === null
        ? null
        : {
            ...origin,
            onOriginSignIn: () => !expired && origin.onOriginSignIn(),
          };
    try {
      const answer = await Promise.race([
        attach.mutateAsync({ epicId, teamId, operation, ownerKept }),
        deadline.promise,
      ]).finally(() => window.clearTimeout(timer));
      if (answer === false) {
        if (origin?.onOriginSignIn() && current() && ownerKept())
          toast.error("Reconnect to this computer and retry.");
        return false;
      }
    } catch (error) {
      // Older computers do not prepare attachments. Keep the fork dialog's
      // compatibility path, but never continue after a refusal.
      if (!isAttachEnvironmentUnsupported(error)) return false;
    }
    return operation?.onOriginSignIn() === true && current() && ownerKept();
  };
}
