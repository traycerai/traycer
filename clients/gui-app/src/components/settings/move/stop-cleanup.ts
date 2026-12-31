import { githubConnectorLabel, isGithubConnector } from "./connector-labels";
import type { EnvironmentStatusResponse } from "@traycer/protocol/host/environment-schemas";
import { stoppedSharingAt } from "@/components/settings/move/status-planes";
import {
  FAILURE_REASONS,
  itemLabel,
} from "@/components/settings/personal/personal-page-status";
import { ownValue } from "@/lib/own-value";

// After Stop, status.items holds only unfinished removals. Pending items are
// in progress. Failed or unsupported ones remain until a retry succeeds.
export interface StopCleanup {
  readonly pendingLine: string | null;
  /** One line per removal that could not be made, by item (kind and key). */
  readonly failedLines: readonly {
    readonly id: string;
    readonly text: string;
  }[];
}

export function stopCleanup(
  status: EnvironmentStatusResponse,
  logins: ReadonlyMap<string, string>,
): StopCleanup | null {
  if (stoppedSharingAt(status) === null) return null;
  const pending = status.items.filter((item) => item.status === "pending");
  const failedLines: { readonly id: string; readonly text: string }[] = [];
  for (const item of status.items) {
    const name = isGithubConnector(item)
      ? githubConnectorLabel(item.key, logins)
      : itemLabel(item);
    const id = JSON.stringify([item.kind, item.key]);
    if (item.status === "unsupported") {
      failedLines.push({
        id,
        text: `${name} couldn't be removed: not supported on this version.`,
      });
    } else if (item.status === "failed") {
      const { code } = item;
      const reason = ownValue(FAILURE_REASONS, code);
      failedLines.push({
        id,
        text:
          reason === undefined
            ? `${name} couldn't be removed.`
            : `${name} couldn't be removed: ${reason}.`,
      });
    }
  }
  if (pending.length === 0 && failedLines.length === 0) return null;
  return {
    pendingLine:
      pending.length === 0
        ? null
        : `${pending.length} ${pending.length === 1 ? "item" : "items"} still being removed from this computer.`,
    failedLines,
  };
}
