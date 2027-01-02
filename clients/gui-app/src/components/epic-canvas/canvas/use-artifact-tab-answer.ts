import {
  artifactIndexPinConfirmsAbsence,
  artifactIndexRetentionKey,
  artifactIndexAttachmentSubscription,
} from "@/stores/epics/artifact-index/artifact-index-record-evidence";
import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { ArtifactRecordMode } from "@/stores/epics/open-epic/runtime/epic-runtime-projection";
import { useIndexAuthorityEpoch } from "@/hooks/epic/use-drawn-index-answer";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  projectionDisplaysArtifactRecords,
  projectionHasArtifactRecords,
  taskIsReadable,
} from "@/lib/registries/artifact-index-seam";
import {
  isEpicArtifactKind,
  isMarkdownArtifactKind,
} from "@/lib/artifacts/node-display";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  useArtifactPinOn,
  usePinAnswerConfirmed,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  readDrawnTabPin,
  rememberDrawnTabPin,
  type AnsweredPinState,
} from "@/stores/epics/canvas/artifact-tab-pin-cache";

/**
 * What the task can confirm about a tab's artifact. A pending record cannot
 * establish that a saved tab's artifact was removed, and neither can one the
 * computer doesn't hold while the cloud may still have it: `unconfirmed`.
 */
export type ArtifactTabAnswer =
  | "present"
  | "pending"
  | "unconfirmed"
  | "deleted"
  | "missing";

/** What keeps a tab's tile drawn whatever its pin says. */
export interface ArtifactTabProtection {
  /** This device is creating it, and the index may not know it yet. */
  readonly isPendingCreate: boolean;
  /** Its body is held for this user across a change of session. */
  readonly bodyHeld: boolean;
  /** The whole-list row whose body this tab is drawing. */
  readonly projectedArtifact?: { readonly createdAt: number } | null;
}

/**
 * Use the pin for an indexed task or wait until an index or whole-list
 * projection can answer. A deletion marker ends a held body's protection.
 */
export function useArtifactTabAnswer(
  tab: Pick<EpicCanvasTileRef, "id" | "instanceId" | "type">,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer | null {
  const isArtifact = isEpicArtifactKind(tab.type);
  const handoff = useWholeListBodyHandoff(
    tab,
    isArtifact ? (protection.projectedArtifact ?? null) : null,
  );
  const { pin, hasSource, confirmed, isUnconfirmed } = useArtifactTabPin(
    tab.instanceId,
    isArtifact ? tab.id : null,
    handoff,
  );
  const projected = useMaybeEpicStore(
    projectionDisplaysArtifactRecords,
    projectionDisplaysArtifactRecords(null),
  );
  const staysDrawn = useObjectTabStaysDrawn(tab, pin, {
    shown: projected,
    artifact: protection.projectedArtifact ?? null,
  });
  const undecided = undecidedArtifactTab(
    protection.isPendingCreate ||
      protection.bodyHeld ||
      handoff !== null ||
      staysDrawn,
    isUnconfirmed,
  );
  if (pin !== null) return answeredArtifactTab(pin, protection);
  if (!hasSource) return isArtifact && !projected ? undecided : null;
  return projected && confirmed ? "present" : undecided;
}

/** What a tab is taken for until its pin is answered. */
function undecidedArtifactTab(
  keepsTile: boolean,
  isUnconfirmed: boolean,
): ArtifactTabAnswer {
  if (keepsTile) return "present";
  return isUnconfirmed ? "unconfirmed" : "pending";
}

interface WholeListBodyHandoff {
  readonly handle: OpenEpicStoreHandle;
  readonly instanceId: string;
  readonly artifactId: string;
  readonly kind: EpicCanvasTileRef["type"];
  readonly createdAt: number | null;
  readonly destination: ArtifactRecordMode | null;
}

type TabIdentity = Pick<EpicCanvasTileRef, "id" | "instanceId" | "type">;

function modeForBodyHandoff(state: OpenEpicState): ArtifactRecordMode | null {
  if (
    state.accessLost ||
    state.epicDeleted !== null ||
    state.hostTransportStatus === "closed" ||
    state.poolTaskStatus === "replace"
  )
    return null;
  const mode = state.artifactRecordMode ?? state.artifactRecordDisplayMode;
  const epoch = state.statusAuthorityEpoch;
  return taskArtifactModeUsesIndex(mode) &&
    epoch !== null &&
    epoch !== mode.authorityEpoch
    ? null
    : mode;
}

function sameDrawnTab(
  drawn: WholeListBodyHandoff | null,
  handle: OpenEpicStoreHandle | null,
  tab: TabIdentity,
): drawn is WholeListBodyHandoff {
  return (
    drawn !== null &&
    drawn.handle === handle &&
    drawn.instanceId === tab.instanceId &&
    drawn.artifactId === tab.id &&
    drawn.kind === tab.type
  );
}

/** A rendered whole-list body bridges only this tab's switch to paged records. */
function useWholeListBodyHandoff(
  tab: TabIdentity,
  row: { readonly createdAt: number } | null,
): WholeListBodyHandoff | null {
  const handle = useMaybeOpenEpicHandle();
  const mode = useMaybeEpicStore(modeForBodyHandoff, null);
  const [drawn, setDrawn] = useState<WholeListBodyHandoff | null>(null);
  const own = sameDrawnTab(drawn, handle, tab) ? drawn : null;
  if (handle === null || mode === null) {
    if (drawn !== null) setDrawn(null);
    return null;
  }
  if (mode.pair === "state1") {
    const createdAt = row?.createdAt ?? null;
    if (row === null) {
      if (drawn !== null) setDrawn(null);
    } else if (
      own === null ||
      own.destination !== null ||
      own.createdAt !== createdAt
    ) {
      setDrawn({
        handle,
        instanceId: tab.instanceId,
        artifactId: tab.id,
        kind: tab.type,
        createdAt,
        destination: null,
      });
    }
    return null;
  }
  if (!holdsHandoff(own, mode)) {
    if (drawn !== null) setDrawn(null);
    return null;
  }
  if (own.destination === null) setDrawn({ ...own, destination: mode });
  return own;
}

function holdsHandoff(
  drawn: WholeListBodyHandoff | null,
  mode: ArtifactRecordMode,
): drawn is WholeListBodyHandoff {
  if (drawn === null) return false;
  const destination = drawn.destination;
  return (
    destination === null ||
    (destination.authorityEpoch === mode.authorityEpoch &&
      destination.replicaGeneration === mode.replicaGeneration)
  );
}

/**
 * Whether a page, canvas or file drawn from the task's `records` or confirmed
 * by its index stays drawn until the index answers. A task opens on
 * the records it saved, and one that moves to another computer gets a new
 * index: that index has yet to say anything about the tab, so its tile keeps
 * what it shows and waits by itself. Records on show without the artifact
 * end it. A document's body is held by its own record instead.
 */
function useObjectTabStaysDrawn(
  tab: TabIdentity,
  pin: AnsweredPinState | null,
  records: {
    readonly shown: boolean;
    readonly artifact: ArtifactTabProtection["projectedArtifact"] | null;
  },
): boolean {
  const userId = useAuthStore(accountUserId);
  const readable = useMaybeEpicStore(taskIsReadable, false);
  const [drawn, setDrawn] = useState<DrawnObjectTab | null>(null);
  const recorded = records.artifact !== null;
  const holds =
    readable &&
    isEpicArtifactKind(tab.type) &&
    !isMarkdownArtifactKind(tab.type) &&
    (pin === null ? recorded || !records.shown : pin === "live");
  const own =
    holds &&
    drawn !== null &&
    drawn.userId === userId &&
    drawn.instanceId === tab.instanceId &&
    drawn.artifactId === tab.id &&
    drawn.kind === tab.type;
  if (own) return true;
  if (holds && (recorded || pin === "live")) {
    setDrawn({
      userId,
      instanceId: tab.instanceId,
      artifactId: tab.id,
      kind: tab.type,
    });
  } else if (drawn !== null) {
    setDrawn(null);
  }
  return false;
}

interface DrawnObjectTab {
  readonly userId: string | null;
  readonly instanceId: string;
  readonly artifactId: string;
  readonly kind: EpicCanvasTileRef["type"];
}

function pinAnswerForTab(
  view: ArtifactPinView | null,
  handoff: WholeListBodyHandoff | null,
): AnsweredPinState | null {
  if (view === null || view.state === "pending") return null;
  if (view.state !== "live" || handoff === null) return view.state;
  const { kind, createdAt } = view.row.artifact;
  return handoff.kind !== kind ||
    (handoff.createdAt !== null && handoff.createdAt !== createdAt)
    ? "unknownId"
    : "live";
}

function useArtifactTabPin(
  instanceId: string,
  id: string | null,
  handoff: WholeListBodyHandoff | null,
): {
  readonly pin: AnsweredPinState | null;
  readonly hasSource: boolean;
  readonly confirmed: boolean;
  readonly isUnconfirmed: boolean;
} {
  const active = useArtifactIndexSession();
  const display = useArtifactIndexDisplaySession();
  const view = useArtifactPinOn(display, id, "row");
  const answered = usePinAnswerConfirmed(active, id);
  const confirmed =
    id !== null &&
    active !== null &&
    active === display &&
    (projectionHasArtifactRecords(null) || answered);
  const answer = confirmed ? pinAnswerForTab(view, handoff) : null;
  const isUnconfirmed =
    view?.state === "unknownId" &&
    !artifactIndexPinConfirmsAbsence(display, view.state);
  const pin = useDrawnTabPin(
    display,
    instanceId,
    id,
    isUnconfirmed ? null : answer,
  );
  return {
    pin,
    hasSource: view !== null,
    confirmed,
    isUnconfirmed: confirmed && isUnconfirmed,
  };
}

/** Keeps the same tab's answer while its display session is held. */
function useDrawnTabPin(
  session: ArtifactIndexSession | null,
  instanceId: string,
  id: string | null,
  state: AnsweredPinState | null,
): AnsweredPinState | null {
  const epoch = useIndexAuthorityEpoch(session);
  const scope = useSyncExternalStore(
    artifactIndexAttachmentSubscription(session),
    () => artifactIndexRetentionKey(session, epoch),
  );
  useLayoutEffect(() => {
    if (session !== null && id !== null && state !== null) {
      rememberDrawnTabPin(instanceId, session, { epoch: scope, id, state });
    }
  }, [session, instanceId, scope, id, state]);

  if (session === null || id === null) return null;
  return state ?? readDrawnTabPin(instanceId, session, scope, id);
}

function answeredArtifactTab(
  state: AnsweredPinState,
  protection: ArtifactTabProtection,
): ArtifactTabAnswer {
  switch (state) {
    case "deleted":
      return protection.isPendingCreate ? "present" : "deleted";
    case "unknownId":
      return protection.isPendingCreate || protection.bodyHeld
        ? "present"
        : "missing";
    case "live":
      return "present";
  }
}

/** Whether nothing says yet if the tab's artifact exists. */
export function isUndecided(
  answer: ArtifactTabAnswer | null,
): answer is "pending" | "unconfirmed" {
  return answer === "pending" || answer === "unconfirmed";
}

/**
 * Why a tab's tile says its record is gone, or `null` while it draws: an
 * artifact tab's pin answer where it has one, else the projection's deletion.
 */
export function tabRemoval(
  answer: ArtifactTabAnswer | null,
  projectedDeleted: boolean,
): "deleted" | "missing" | null {
  if (answer === null) return projectedDeleted ? "deleted" : null;
  return answer === "deleted" || answer === "missing" ? answer : null;
}
