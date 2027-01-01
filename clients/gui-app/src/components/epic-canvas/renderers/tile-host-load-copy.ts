import { unreachedMessage } from "@/lib/host/lease-unavailability";
import type { HostLeaseDeadState } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { BoundedHostLoad } from "@/hooks/host/use-bounded-host-load";

/**
 * The words for every bounded tile-load state, as pure functions.
 *
 * Split out of `tile-host-load-state.tsx` for the reason that file's own
 * neighbour `chat-tile-runtime-gate.tsx` records: a module that exports both
 * components and plain functions breaks Fast Refresh. It also means the copy
 * can be asserted without mounting anything.
 */

export type TileLoadSubject =
  | "agent"
  | "terminal"
  | "shell-output"
  | "diff"
  | "pull-request"
  | "document";

/**
 * The noun each subject is called in copy. A table rather than the union
 * member itself so the wire-ish key and the reader-facing word can differ
 * ("shell-output" is not a phrase anyone says).
 */
const SUBJECT_NOUN: Record<TileLoadSubject, string> = {
  agent: "agent",
  terminal: "terminal",
  "shell-output": "output",
  diff: "diff",
  "pull-request": "pull request",
  document: "document",
};

export function tileLoadNoun(subject: TileLoadSubject): string {
  return SUBJECT_NOUN[subject];
}

/**
 * Key the messages on the contract so adding a new dead reason requires
 * a message for it at compile time.
 */
const DEAD_MESSAGE: Record<
  HostLeaseDeadState["reason"],
  (noun: string, named: string) => string
> = {
  offline: (noun, named) =>
    `${named} is offline, so this ${noun} can't be loaded. It will load once that host is back.`,
  removed: (noun, named) =>
    `${named} was removed from your account, so this ${noun} can't be loaded.`,
  incompatible: (noun, named) =>
    `${named} needs to be updated before this ${noun} can be loaded.`,
};

/**
 * How tile copy names a host: its label, quoted, or "the host" when the
 * directory has not resolved a label, instead of printing a raw uuid at a
 * person. Shared with the chat tile's pre-content copy, so a chat and every
 * other tile name one host the same way.
 */
export function tileHostName(hostLabel: string | null): string {
  return hostLabel === null ? "the host" : `"${hostLabel}"`;
}

/**
 * The dead-lease sentence on its own, for a surface that decides its own arms
 * (the chat tile's pre-content presentation) but must word a dead host exactly
 * as every other tile does.
 */
export function tileDeadMessage(
  dead: HostLeaseDeadState,
  noun: string,
  hostLabel: string | null,
): string {
  const named =
    hostLabel === null ? "The host" : `Host ${tileHostName(hostLabel)}`;
  return DEAD_MESSAGE[dead.reason](noun, named);
}

/** Assert the message because an empty mount also has no spinner. */
export function tileHostLoadMessage(
  load: Exclude<BoundedHostLoad, { kind: "ready" }>,
  noun: string,
): string {
  const named = tileHostName(load.hostLabel);
  switch (load.kind) {
    case "connecting":
      return `Waiting for ${named} to start…`;
    case "loading":
      return `Loading this ${noun} from ${named}…`;
    case "timed-out":
      // Says what is true - the host did not answer in time - and refuses to
      // guess why. The host may be fine and merely slow, so a death claim
      // here would be the same lie the `indeterminate` arm of
      // `useHostReachability` exists to avoid.
      return `This ${noun} hasn't loaded from ${named} yet. That host hasn't answered.`;
    case "dead":
      return load.unreached
        ? unreachedTileMessage(noun, load.hostLabel)
        : tileDeadMessage(load.dead, noun, load.hostLabel);
  }
}

export function unreachedTileMessage(
  noun: string,
  hostLabel: string | null,
): string {
  return `${unreachedMessage(hostLabel, "full")} This ${noun} will load once that host is back.`;
}
