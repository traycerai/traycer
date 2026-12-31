import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import type { SandboxSetupTarget } from "@/components/sandbox-setup/sandbox-setup-account";
import {
  useSandboxListSelection,
  useSandboxRow,
} from "@/hooks/sandboxes/use-sandbox-list-query";

/**
 * How many sandboxes a setup is for are running, builds' own left out.
 * `undefined` or `null` while the list has not answered.
 */
export function useRunningSetupSandboxes(
  target: SandboxSetupTarget,
): number | null | undefined {
  const { environmentId, os } = target;
  return useSandboxListSelection(
    (list: SandboxListResponse | null) =>
      list === null
        ? null
        : list.sandboxes.filter(
            (row) =>
              row.environmentId === environmentId &&
              row.os === os &&
              row.state === "awake" &&
              row.setupBuild !== true,
          ).length,
    false,
  ).data;
}

/** Whether `hostId` is a running sandbox the setup is for, as far as listed. */
export function useIsRunningSetupSandbox(
  target: SandboxSetupTarget,
  hostId: string | null,
): boolean {
  const row = useSandboxRow("hostId", hostId, hostId !== null);
  return (
    row !== undefined &&
    row.environmentId === target.environmentId &&
    row.os === target.os &&
    row.state === "awake"
  );
}

/** The host this chat runs on, when that is a running sandbox the setup is for. */
export function useSetupSandboxHere(target: SandboxSetupTarget): string | null {
  const hostId = useMaybeChatTranscript()?.hostId ?? null;
  return useIsRunningSetupSandbox(target, hostId) ? hostId : null;
}
