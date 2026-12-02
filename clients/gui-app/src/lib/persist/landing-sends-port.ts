import { v4 as uuidv4 } from "uuid";
import { create } from "zustand";
import type {
  LandingDraftDeleteTarget,
  LandingDraftRetirementSnapshot,
  LandingSendSettlement,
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
  onRetirementsChange(
    handler: (snapshot: LandingDraftRetirementSnapshot) => void,
  ): { dispose(): void };
  onChange(handler: (view: LandingSendsView | null) => void): {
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

export interface LandingDraftRetirementMirror {
  readonly revision: number;
  readonly retiredIds: ReadonlySet<string> | null;
  readonly freshIds: ReadonlyMap<string, number>;
}

const UNREAD_RETIREMENTS: LandingDraftRetirementMirror = {
  revision: -1,
  retiredIds: null,
  freshIds: new Map(),
};

export const useLandingDraftRetirements =
  create<LandingDraftRetirementMirror>()(() => UNREAD_RETIREMENTS);

function hearRetirements(snapshot: LandingDraftRetirementSnapshot): void {
  const current = useLandingDraftRetirements.getState();
  if (snapshot.revision <= current.revision) return;
  useLandingDraftRetirements.setState({
    revision: snapshot.revision,
    retiredIds:
      snapshot.retiredIds === null ? null : new Set(snapshot.retiredIds),
    freshIds: new Map(
      [...current.freshIds].filter(([, heldRevision]) =>
        snapshot.retiredIds === null
          ? heldRevision >= snapshot.revision
          : heldRevision > snapshot.revision,
      ),
    ),
  });
}

export function desktopLandingDraftPresentation(
  draftId: string,
  view: LandingDraftRetirementMirror | undefined,
): LandingDraftAdmission {
  const { retiredIds, freshIds } =
    view ?? useLandingDraftRetirements.getState();
  if (retiredIds === null)
    return freshIds.has(draftId) ? "allowed" : "unavailable";
  return retiredIds.has(draftId) ? "retired" : "allowed";
}

let bridge: LandingSendsBridge | null = null;
let appliedDraftClear = 0;

/**
 * Serve the landing sends from main in this window. The desktop entry calls
 * it before the app loads.
 */
export function installDesktopLandingSends(next: LandingSendsBridge): void {
  bridge = next;
  appliedDraftClear = 0;
  useLandingSendStamps.setState({ view: null });
  useLandingDraftRetirements.setState(UNREAD_RETIREMENTS);
  next.onRetirementsChange((snapshot) => {
    if (bridge === next) hearRetirements(snapshot);
  });
  const retirement = next.call({ kind: "retirement-view" });
  if (retirement.kind === "retirement-view")
    hearRetirements(retirement.snapshot);
  next.onChange((view) => {
    if (bridge === next) hearView(view);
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

function hearView(view: LandingSendsView | null): void {
  if (view === null) {
    useLandingSendStamps.setState({ view });
    return;
  }
  const current = useLandingSendStamps.getState().view;
  if (current !== null && view.deliveryRevision < current.deliveryRevision)
    return;
  useLandingSendStamps.setState({ view });
}

export function desktopLandingDraftIsDelivered(draftId: string): boolean {
  return desktopLandingDraftAdmission(draftId) === "retired";
}

export type LandingDraftAdmission = "allowed" | "retired" | "unavailable";

/** A snapshot or host row can arrive before the delivery's broadcast. */
export function desktopLandingDraftAdmission(
  draftId: string,
): LandingDraftAdmission {
  if (bridge === null) return "allowed";
  const answer = bridge.call({ kind: "check-draft", draftId });
  if (answer.kind !== "draft-checked") return "unavailable";
  return answer.delivered ? "retired" : "allowed";
}

/** Only a newly minted ID can pass admission while the ledger is unreadable. */
export function allocateLandingDraftId(): string {
  if (bridge === null) return uuidv4();
  const answer = bridge.call({ kind: "allocate-draft" });
  if (answer.kind !== "draft-allocated")
    throw new Error("main could not allocate a landing draft ID");
  const state = useLandingDraftRetirements.getState();
  if (answer.heldRevision !== null && answer.heldRevision >= state.revision)
    useLandingDraftRetirements.setState({
      freshIds: new Map(state.freshIds).set(
        answer.draftId,
        answer.heldRevision,
      ),
    });
  return answer.draftId;
}

export function landingDraftClearApplied(revision: number): void {
  appliedDraftClear = Math.max(appliedDraftClear, revision);
}

export function retireDesktopLandingDraft(
  draftId: string,
  deleteTarget: LandingDraftDeleteTarget | null,
  hostDeleted: boolean,
): boolean {
  if (bridge === null) return true;
  const answer = bridge.call({
    kind: "retire-draft",
    draftId,
    clearRevision: appliedDraftClear,
    deleteTarget,
    hostDeleted,
  });
  heard(answer);
  return answer.kind === "draft-retired";
}

function heard(response: LandingSendsResponse): void {
  if ("view" in response) hearView(response.view);
}

/** Main's stamps now; `null` when main cannot serve them. */
export function readLandingSendStamps(): LandingSendStamps | null {
  const answer = requireBridge().call({ kind: "list" });
  heard(answer);
  return answer.kind === "listed" ? answer.view.stamps : null;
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

export type LandingSendSettleResult =
  | "settled"
  | "stale"
  | "held-after-clear"
  | "unavailable";

/**
 * The outcome of the Send `stamp` names. `stale` when the draft's stamp is
 * no longer that one: a Clear or another settlement took it.
 */
export function settleLandingSend(input: {
  readonly draftId: string;
  readonly stamp: LandingSendStamp;
  readonly outcome: LandingSendSettlement;
}): LandingSendSettleResult {
  const answer = requireBridge().call({
    kind: "settle",
    draftId: input.draftId,
    epicId: input.stamp.epicId,
    sentAt: input.stamp.sentAt,
    outcome: input.outcome,
  });
  heard(answer);
  return answer.kind === "settled" ||
    answer.kind === "stale" ||
    answer.kind === "held-after-clear"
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

/** Record the owning host's delete answer against the exact intent. */
export function confirmDeliveredLandingDraftDelete(
  draftId: string,
  revision: number,
  target: LandingDraftDeleteTarget,
): void {
  heard(
    requireBridge().call({
      kind: "confirm-delete",
      draftId,
      revision,
      ...target,
    }),
  );
}

/** A host document can supply the missing route of a pre-upgrade delivery. */
export function resolveDeliveredLandingDraftDelete(
  draftId: string,
  target: LandingDraftDeleteTarget,
): void {
  const view = useLandingSendStamps.getState().view;
  if (
    view === null ||
    !view.deliveries.some(
      (delivery) =>
        delivery.draftId === draftId && delivery.deleteTarget === null,
    )
  )
    return;
  heard(
    requireBridge().call({ kind: "resolve-delete-target", draftId, ...target }),
  );
}
