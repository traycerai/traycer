import {
  HOST_OWNER_CHANGED_MESSAGE,
  hostOwnerChanged,
  type HostOwnerRead,
} from "@/lib/host/host-owner";
import {
  HostRequestAbortedError,
  mayHaveReachedHost,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { reportableWarningToast } from "@/lib/reportable-error-toast";
import { CHAT_ACTION_REPORT_CONTEXT } from "@/lib/toast/chat-error-notice-toast";

/** Says once why a message came back. */
export function tellHostOwnerChanged(): void {
  reportableWarningToast(
    HOST_OWNER_CHANGED_MESSAGE,
    { id: "host-owner-changed" },
    CHAT_ACTION_REPORT_CONTEXT,
  );
}

/** Stops, and says why, a send whose text is still in its message box. */
export function stoppedForNewOwner(
  saved: HostOwnerRead | null | undefined,
  hostId: string | null,
): boolean {
  if (hostId === null || !hostOwnerChanged(saved, hostId)) return false;
  tellHostOwnerChanged();
  return true;
}

/**
 * Whether `error` is a request that was held back because its computer changed
 * owner. One that may already have gone out is not: its answer is unknown.
 */
export function heldBackForNewOwner(
  error: unknown,
  saved: HostOwnerRead | null | undefined,
  hostId: string,
): boolean {
  return (
    error instanceof HostRequestAbortedError &&
    !mayHaveReachedHost(error) &&
    hostOwnerChanged(saved, hostId)
  );
}
