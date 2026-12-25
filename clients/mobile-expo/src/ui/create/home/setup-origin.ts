import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import type { SandboxSetupDraftOrigin } from "@/lib/sandboxes/sandbox-setup-origin";
import type { ComputerClient } from "../../../client";
import { toast } from "../../parts";
import { fleetOf } from "../../settings/machine/fleet";
import { request } from "../creation";

const METHOD = "sandboxSetup.recordTaskStarted";

/**
 * Tells the task that offered to set up an environment which task now does it.
 * Only one that runs on a sandbox of that environment does.
 */
export function recordSetupTask(
  computer: ComputerClient,
  origin: SandboxSetupDraftOrigin,
  made: { readonly hostId: string; readonly epicId: string },
) {
  record(computer, origin, made).catch(() => {
    if (computer.accountReads?.signal.aborted !== true)
      toast({ message: setupErrorText.save, tone: "error" });
  });
}

async function record(
  computer: ComputerClient,
  origin: SandboxSetupDraftOrigin,
  { hostId, epicId }: { readonly hostId: string; readonly epicId: string },
) {
  const { sandboxes } = fleetOf(computer);
  const sets = async () =>
    (await sandboxes.value()).some(
      (sandbox) =>
        sandbox.hostId === hostId &&
        sandbox.environmentId === origin.environmentId,
    );
  if (!(await sets())) {
    // The sandbox may be newer than the list.
    await sandboxes.reread();
    if (!(await sets())) return;
  }
  const tell = async ({ remote }: ComputerClient) => {
    if (remote === null || remote.unaryVersion(METHOD) === null) return;
    await request(remote, METHOD, {
      epicId: origin.epicId,
      repository: origin.repository,
      setupEpicId: epicId,
    });
  };
  if (origin.hostId === computer.remote?.hostId) return tell(computer);
  const lent = await computer.borrow?.(origin.hostId);
  if (lent === undefined) return;
  try {
    await tell(lent.computer);
  } finally {
    lent.release();
  }
}
