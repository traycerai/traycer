import { guiHarnessIdSchema } from "@traycer/protocol/host/agent/shared";
import { harnessDisplayName } from "@/components/session-import/session-import-model";

/**
 * "Claude Code" for a GUI harness, the raw id for anything else.
 *
 * `harnessDisplayName` takes the GUI union, and a stored candidate may name a
 * vendor outside it. Printing the id is the honest fallback: it is what is
 * saved, and inventing a friendly name for a harness this surface cannot
 * describe would be a label with nothing behind it.
 *
 * Takes a plain `string` rather than `TierCandidate["harnessId"]`, because the
 * `safeParse` below is the whole mechanism and it does not care where the id
 * came from. A narrower parameter only forced the next caller with a
 * `string`-typed id - the host-switch clone toast - to re-implement this body,
 * which is the second way to name one vendor that this module exists to
 * prevent.
 */
export function harnessLabel(harnessId: string): string {
  const parsed = guiHarnessIdSchema.safeParse(harnessId);
  return parsed.success ? harnessDisplayName(parsed.data) : harnessId;
}
