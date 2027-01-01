/**
 * Timing marks for a computer becoming reachable and this window's first
 * connection to it. Logging only, the same for every remote computer: its own
 * id, ordinals, durations and offsets on this window's `performance` clock.
 */
import {
  observeRemoteDials,
  type RemoteDialStep,
} from "@traycer/protocol/host-transport/remote/dial-timing";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { ListRead } from "@traycer/protocol/common/list-read";
import { dialableHostEndpointFor } from "@/lib/host/transport-key";
import { appLogger, type AppLogValue } from "@/lib/logger";

// Named for what asked for the read. A push is the registry's ring and an
// arrival is a send waiting for its computer's row; the other reads keep their
// trigger's own name.
type ListingAsker = "timer" | "registration" | "stamp";

let asker: ListingAsker | null = null;

/**
 * Names who asked for any listing read `read` starts. A read starts before the
 * call that asked for it returns, so the name never outlives it. The first
 * asker named wins, so a pacer keeps the name its caller gave.
 */
export function askListing<T>(who: ListingAsker, read: () => T): T {
  if (asker !== null) return read();
  asker = who;
  try {
    return read();
  } finally {
    asker = null;
  }
}

/** On a later task, so that writing a line delays nothing it times. */
function logLater(
  message: string,
  fields: Readonly<Record<string, AppLogValue>>,
): void {
  setTimeout(() => appLogger.info(message, fields), 0);
}

/** What an unnamed read's asker is called. */
function readName(read: ListRead | { joined: () => void }): string {
  if (typeof read === "object") return "arrival";
  if (read === "registry-directory:ring") return "push";
  return read.replace("registry-directory:", "");
}

/** Taken as a read starts; `finish` when the listing it brought is committed. */
export function beginListingRead(read: ListRead | { joined: () => void }): {
  readonly finish: (
    dialable: ReadonlySet<string>,
    entries: readonly HostDirectoryEntry[],
    localHostId: string | null,
  ) => Set<string>;
} {
  const startedAt = performance.now();
  const listedBy = asker ?? readName(read);
  return {
    finish: (dialable, entries, localHostId) => {
      const now = performance.now();
      const next = new Set<string>();
      for (const entry of entries) {
        if (
          entry.hostId === localHostId ||
          dialableHostEndpointFor(entry, false) === null
        )
          continue;
        next.add(entry.hostId);
        if (dialable.has(entry.hostId)) continue;
        logLater("[remote-listed]", {
          hostId: entry.hostId,
          listedDialableMs: Math.round(now),
          listedBy,
          listingReadMs: Math.round(now - startedAt),
        });
      }
      return next;
    },
  };
}

interface Dial {
  readonly startedAt: number;
  readonly steps: Map<RemoteDialStep, number>;
  readonly ordinal: number;
  parkedMs: number | null;
  parkedAt: number | null;
}

// A waiting session can be abandoned without an answer. Never hold it alive.
// Only the per-computer counter survives a session in this window.
let dials = new WeakMap<object, Dial>();
const ordinals = new Map<string, number>();

function between(
  steps: Map<RemoteDialStep, number>,
  from: RemoteDialStep,
  to: RemoteDialStep,
): number | null {
  const start = steps.get(from);
  const end = steps.get(to);
  return start === undefined || end === undefined || end < start
    ? null
    : Math.round(end - start);
}

function writeDial(session: object, hostId: string, dial: Dial): void {
  dials.delete(session);
  const { steps } = dial;
  const at = (step: RemoteDialStep): number | null => {
    const value = steps.get(step);
    return value === undefined ? null : Math.round(value);
  };
  logLater("[remote-dial]", {
    hostId,
    dial: dial.ordinal,
    dialStartMs: Math.round(dial.startedAt),
    firstRequestSentMs: at("request"),
    firstAnswerMs: at("answer"),
    grant_ms: between(steps, "grant-post", "grant-answer"),
    adopt_ms: between(steps, "adopt", "adopted"),
    relay_attach_ms: between(steps, "socket", "attached"),
    parked_ms: dial.parkedMs,
    peer_ms: between(steps, "attached", "opening"),
    open_ms: between(steps, "opening", "ready"),
  });
}

function endPark(dial: Dial, now: number): void {
  if (dial.parkedAt === null) return;
  dial.parkedMs = Math.round((dial.parkedMs ?? 0) + now - dial.parkedAt);
  dial.parkedAt = null;
}

function noteStep(session: object, hostId: string, step: RemoteDialStep): void {
  const dial = dials.get(session);
  if (step === "dial") {
    const now = performance.now();
    if (dial !== undefined) {
      if (!dial.steps.has("ready")) {
        // Keep the first start and all parked time, but only the last leg's steps.
        endPark(dial, now);
        dial.steps.clear();
        return;
      }
      writeDial(session, hostId, dial);
    }
    const ordinal = (ordinals.get(hostId) ?? 0) + 1;
    ordinals.set(hostId, ordinal);
    dials.set(session, {
      startedAt: now,
      ordinal,
      steps: new Map(),
      parkedAt: null,
      parkedMs: null,
    });
    return;
  }
  if (dial === undefined) return;
  const { steps } = dial;
  if (step === "closed") {
    endPark(dial, performance.now());
    writeDial(session, hostId, dial);
  } else if (step === "answer") {
    if (!steps.has("request")) return;
    steps.set(step, performance.now());
    writeDial(session, hostId, dial);
  } else if (step === "request") {
    if (!steps.has(step)) steps.set(step, performance.now());
  } else if (!steps.has("ready")) {
    if (step === "parked") {
      dial.parkedAt ??= performance.now();
      return;
    }
    if (step === "grant-post") {
      steps.delete("grant-answer");
      steps.delete("adopt");
      steps.delete("adopted");
    }
    steps.set(step, performance.now());
  }
}

export function installRemoteDialMarks(): void {
  observeRemoteDials(noteStep);
}

export function resetRemoteDialMarksForTests(): void {
  observeRemoteDials(null);
  dials = new WeakMap();
  ordinals.clear();
}
