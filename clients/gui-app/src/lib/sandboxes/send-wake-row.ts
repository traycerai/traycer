import type { QueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  followSandboxDispatch,
  sandboxListReadBoundary,
  sandboxRowQueryOptions,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { isDocumentVisible } from "@/lib/dom/document-visibility";
import { holdConnectedDoorbell } from "@/lib/host/connected-doorbell";

/** A Send can be waiting inside the shared wake before its staged runner
 * begins. Offer only the row to that wake's existing operation checks. */
export function watchSendWakeRow(input: {
  readonly client: QueryClient;
  readonly auth: AuthService;
  readonly userId: string;
  readonly row: Pick<SandboxSummary, "id" | "hostId">;
  readonly current: () => boolean;
  readonly offer: (answer: SandboxSummary) => void;
}) {
  const { client, auth, userId, row, current, offer } = input;
  if (typeof auth.getSandbox !== "function") return () => {};
  const options = sandboxRowQueryOptions(auth, userId, row.id, true);
  let closed = false;
  let boundary: number | null = null;
  let reading = false;
  const active = () => !closed && current() && isDocumentVisible();
  const dispatched = (sequence: number) => {
    if (boundary !== null && sequence > boundary) boundary = null;
  };

  async function read(): Promise<void> {
    // Coalesce frames in this turn. A later frame during the request can
    // still require a trailing read if this one doesn't settle the wake.
    await Promise.resolve();
    while (boundary !== null && active()) {
      const before = boundary;
      const pending = client.fetchQuery({
        ...options,
        staleTime: 0,
        meta: { ...options.meta, singleOnly: true },
      });
      const joined = { older: false };
      const stop = followSandboxDispatch(
        client,
        options.queryKey,
        (sequence) => {
          joined.older = sequence <= before;
          dispatched(sequence);
        },
      );
      const answer = await pending.catch(() => null);
      stop();
      if (!active()) break;
      if (answer && answer.sequence !== null) dispatched(answer.sequence);
      if (
        answer?.kind === "row" &&
        answer.sequence !== null &&
        answer.sequence > before &&
        answer.row?.hostId === row.hostId
      ) {
        offer(answer.row);
      }
      // An unavailable or cancelled request with no dispatch is not a
      // reason to spin. Only a joined miss or a newer ring can owe work.
      if (boundary === before && !joined.older) break;
    }
    reading = false;
  }

  const drop = holdConnectedDoorbell(client, row.hostId, () => {
    if (!active()) return;
    boundary = sandboxListReadBoundary();
    if (reading) return;
    reading = true;
    void read();
  });
  return () => {
    closed = true;
    drop();
  };
}
