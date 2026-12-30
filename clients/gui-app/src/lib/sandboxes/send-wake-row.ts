import type { QueryClient } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  followSandboxDispatch,
  isLatestSandboxRow,
  probeSandboxRow,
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

  const target = {
    client,
    auth,
    userId,
    sandboxId: row.id,
    hostId: row.hostId,
    current: active,
  };
  async function readAfterRing(observe: (sequence: number) => void) {
    if (client.getQueryState(options.queryKey)?.fetchStatus !== "fetching") {
      return probeSandboxRow(target, observe);
    }
    const pending = client.fetchQuery({ ...options, staleTime: 0 });
    const stop = followSandboxDispatch(client, options.queryKey, observe);
    try {
      return await pending;
    } finally {
      stop();
    }
  }

  async function read(): Promise<void> {
    // Coalesce frames in this turn. A later frame during the request can
    // still require a trailing read if this one doesn't settle the wake.
    await Promise.resolve();
    while (boundary !== null && active()) {
      const before = boundary;
      const joined = { older: false };
      const observe = (sequence: number) => {
        joined.older = sequence <= before;
        dispatched(sequence);
      };
      const answer = await readAfterRing(observe).catch(() => null);
      if (!active()) break;
      if (answer && answer.sequence !== null) dispatched(answer.sequence);
      if (
        answer?.kind === "row" &&
        answer.sequence !== null &&
        answer.sequence > before &&
        answer.row?.hostId === row.hostId &&
        isLatestSandboxRow(target, answer)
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
