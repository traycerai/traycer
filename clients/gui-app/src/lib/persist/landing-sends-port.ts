import { create } from "zustand";
import type {
  LandingSendStamp,
  LandingSendStamps,
  LandingSendsRequest,
  LandingSendsResponse,
} from "@traycer-clients/shared/landing-send-operations";

/**
 * The desktop main process's landing sends
 * (`window.runnerHost.landingSends`): the drafts with a Send in flight. Every
 * call is synchronous, and a change is answered once it is on disk.
 */
export interface LandingSendsBridge {
  call(request: LandingSendsRequest): LandingSendsResponse;
  onChange(handler: (stamps: LandingSendStamps) => void): {
    dispose(): void;
  };
}

interface LandingSendStampsState {
  /** Main's stamps as this window last heard them; `null` until read. */
  readonly stamps: LandingSendStamps | null;
}

/** This window's mirror of main's stamps. Only main writes a stamp. */
export const useLandingSendStamps = create<LandingSendStampsState>()(() => ({
  stamps: null,
}));

let bridge: LandingSendsBridge | null = null;

/**
 * Serve the landing sends from main in this window. The desktop entry calls
 * it before the app loads.
 */
export function installDesktopLandingSends(next: LandingSendsBridge): void {
  bridge = next;
  next.onChange((stamps) => {
    useLandingSendStamps.setState({ stamps });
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
    useLandingSendStamps.setState({ stamps: response.stamps });
}

/** Main's stamps now; `null` when main cannot serve them. */
export function readLandingSendStamps(): LandingSendStamps | null {
  const answer = requireBridge().call({ kind: "list" });
  heard(answer);
  return answer.kind === "unavailable" ? null : answer.stamps;
}

/** The Send in flight of `draftId`, as this window last heard. */
export function selectLandingSendStamp(
  state: LandingSendStampsState,
  draftId: string,
): LandingSendStamp | null {
  return state.stamps !== null && Object.hasOwn(state.stamps, draftId)
    ? (state.stamps[draftId] ?? null)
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
