import { create } from "zustand";
import type {
  LandingSendStamp,
  LandingSendStamps,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";

/**
 * The desktop main process's landing sends
 * (`window.runnerHost.landingSends`): the drafts with a Send in flight, and
 * the deliveries main still keeps. Every call is synchronous, and a change
 * is answered once it is on disk.
 */
export interface LandingSendsBridge {
  call(request: LandingSendsRequest): LandingSendsResponse;
  onChange(handler: (view: LandingSendsView) => void): {
    dispose(): void;
  };
}

interface LandingSendsMirror {
  /** Main's view as this window last heard it; `null` until read. */
  readonly view: LandingSendsView | null;
}

/** This window's mirror of main's view. Only main writes a stamp. */
export const useLandingSendStamps = create<LandingSendsMirror>()(() => ({
  view: null,
}));

let bridge: LandingSendsBridge | null = null;

/**
 * Serve the landing sends from main in this window. The desktop entry calls
 * it before the app loads.
 */
export function installDesktopLandingSends(next: LandingSendsBridge): void {
  bridge = next;
  next.onChange((view) => {
    useLandingSendStamps.setState({ view });
  });
  readLandingSendStamps();
}

/** Whether this window keeps its landing Sends in main (the desktop). */
export function desktopLandingSends(): boolean {
  return bridge !== null;
}

function requireBridge(): LandingSendsBridge {
  if (bridge === null) throw new Error("landing sends are not kept here");
  return bridge;
}

function heard(response: LandingSendsResponse): void {
  if (response.kind !== "unavailable")
    useLandingSendStamps.setState({ view: response.view });
}

/** Main's stamps now; `null` when main cannot serve them. */
export function readLandingSendStamps(): LandingSendStamps | null {
  const answer = requireBridge().call({ kind: "list" });
  heard(answer);
  return answer.kind === "unavailable" ? null : answer.view.stamps;
}

/** The Send in flight of `draftId`, as this window last heard. */
export function selectLandingSendStamp(
  state: LandingSendsMirror,
  draftId: string,
): LandingSendStamp | null {
  const stamps = state.view?.stamps;
  return stamps !== undefined && Object.hasOwn(stamps, draftId)
    ? (stamps[draftId] ?? null)
    : null;
}

export type LandingSendStampResult =
  | "stamped"
  | "sending"
  | "changed"
  | "unavailable";

/** Stamp `draftId` as sending; only a stamped Send may go. */
export function stampLandingSend(
  draftId: string,
  stamp: LandingSendStamp,
): LandingSendStampResult {
  const answer = requireBridge().call({ kind: "stamp", draftId, stamp });
  heard(answer);
  return answer.kind === "stamped" ||
    answer.kind === "sending" ||
    answer.kind === "changed"
    ? answer.kind
    : "unavailable";
}

export type LandingSendSettleResult = "settled" | "stale" | "unavailable";

/**
 * The outcome of the Send `stamp` names. `stale` when the draft's stamp is
 * no longer that one: a Clear or another settlement took it.
 */
export function settleLandingSend(input: {
  readonly draftId: string;
  readonly stamp: LandingSendStamp;
  readonly outcome: "landed" | "given-up";
}): LandingSendSettleResult {
  const answer = requireBridge().call({
    kind: "settle",
    draftId: input.draftId,
    epicId: input.stamp.epicId,
    sentAt: input.stamp.sentAt,
    outcome: input.outcome,
  });
  heard(answer);
  return answer.kind === "settled" || answer.kind === "stale"
    ? answer.kind
    : "unavailable";
}

/**
 * This window heard every delivery up to `revision` and main holds every
 * write it made before: main may forget what it no longer needs.
 */
export function acknowledgeLandingDeliveries(revision: number): void {
  heard(requireBridge().call({ kind: "ack", revision }));
}

/**
 * Ask main to retire `draftId`, delivered at `revision`. Only on
 * `retiring` may this window store a receipt or delete the draft on a host:
 * main decided against its live copies, and admits no copy of it after.
 */
export function decideLandingDraftRetirement(
  draftId: string,
  revision: number,
): "retiring" | "kept" | "unavailable" {
  const answer = requireBridge().call({ kind: "retire", draftId, revision });
  heard(answer);
  return answer.kind === "retiring" || answer.kind === "kept"
    ? answer.kind
    : "unavailable";
}

/**
 * Storage holds the retirement receipt main decided for `draftId` at
 * `revision`: main may forget its deliveries.
 */
export function reportLandingDraftRetired(
  draftId: string,
  revision: number,
): void {
  heard(requireBridge().call({ kind: "retired", draftId, revision }));
}
