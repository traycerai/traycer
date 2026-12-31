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
 * Accept plain strings so callers with unparsed harness IDs can use
 * the same label lookup.
 */
export function harnessLabel(harnessId: string): string {
  const parsed = guiHarnessIdSchema.safeParse(harnessId);
  return parsed.success ? harnessDisplayName(parsed.data) : harnessId;
}
