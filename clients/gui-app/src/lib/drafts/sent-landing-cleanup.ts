import type { DraftDocument } from "@traycer/protocol/host";
import { landingAuthoredDigest } from "./landing-authored-digest";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SentLanding } from "@traycer-clients/shared/landing-send-operations";
import { cloudDraftPlace, type DraftPlace } from "./draft-place";
import { currentDraftBlobOwnerId } from "./draft-blob-transport";
import { supportsLandingDelete } from "./checked-draft-delete";
import { landingSaveDigest } from "./landing-save-evidence";
import {
  bindSentLandingDelete,
  legacyLandingDeletePending,
} from "./landing-draft-retirement";
import {
  draftMirrorWriteSignal,
  draftMirrorWriteIsCurrent,
} from "./draft-mirror-write-lifetime";
import type { DraftDeleteOutcome } from "./draft-mirror-session";

type Outcome = DraftDeleteOutcome | "conflict";

function matchesSentVersion(
  row: Extract<DraftDocument, { kind: "landing" }>,
  proof: SentLanding["landing"],
): boolean {
  if (proof.outstandingDigest && row.revision === proof.expectedRevision)
    return landingSaveDigest(row) === proof.outstandingDigest;
  if (row.revision === proof.baseRevision && proof.baseDigest)
    return landingAuthoredDigest(row) === proof.baseDigest;
  if (proof.outstandingDigest) return false;
  // For an unnumbered replica or rc.1 read, a later revision or edit time
  // alone can be ignored: all authored fields must still be identical.
  // A replica with redacted folders cannot establish that equality.
  if (proof.route === "foreign" && !proof.baseDigest) return false;
  const digest = landingAuthoredDigest(row);
  return (
    digest === proof.contentDigest &&
    (proof.route !== "foreign" || digest === proof.baseDigest)
  );
}

/** Pick only a frozen version and bind that choice before the first checked write. */
export async function deleteSentLanding(
  draftId: string,
  target: SentLanding,
  owner: DraftPlace | null,
): Promise<Outcome> {
  const { landing, hostId, accountId } = target;
  const { storeId, operationId, outstandingDigest, route } = landing;
  const cloud = route === "foreign" || route === "cloud";
  if (!storeId || (!landing.expectedRevision && route !== "foreign"))
    return "unsupported";
  const place = cloud ? cloudDraftPlace(hostId) : owner;
  if (
    !place ||
    (place.kind === "cloud") !== cloud ||
    (!cloud && place.hostId !== hostId)
  )
    return "failed";
  const signal = draftMirrorWriteSignal();
  const current = () =>
    draftMirrorWriteIsCurrent(signal) &&
    currentDraftBlobOwnerId() === accountId &&
    place.client.getRequestContextUserId() === accountId &&
    place.client.getActiveHostId() === place.hostId;
  const legacy = () => {
    const version = getNegotiatedHostMethodVersion(
      hostId,
      "drafts.deleteChecked",
    );
    return version?.major === 1 && version.minor === 0;
  };
  const verifyRead = async (): Promise<Outcome | number> => {
    const listed = await place.list([draftId]);
    if (!current()) return "failed";
    if (listed.storeId !== storeId) return "conflict";
    const row = listed.drafts.find((item) => item.draftId === draftId);
    if (!row)
      return listed.tombstones.some((item) => item.draftId === draftId)
        ? "absent"
        : "failed";
    if (
      row.kind !== "landing" ||
      row.origin !== "own" ||
      row.ownerHostId !== hostId ||
      row.revision <= 0 ||
      !matchesSentVersion(row, landing)
    )
      return "conflict";
    return row.revision;
  };
  const unnumbered = route === "foreign" && landing.expectedRevision === null;
  const needsBinding = route === "legacy" || unnumbered || !!outstandingDigest;
  const sendChecked = async (
    expectedRevision: number | null,
  ): Promise<Outcome> => {
    const unbound = landing.boundRevision === undefined;
    const active = () => current() && (cloud || supportsLandingDelete(hostId));
    if (!expectedRevision || !active()) return "failed";
    if (
      unbound &&
      needsBinding &&
      !bindSentLandingDelete(draftId, target, expectedRevision)
    )
      return "failed";
    const answer = await place.deleteChecked(
      {
        kind: "landing",
        draftId,
        hostId,
        storeId,
        expectedRevision,
        operationId,
      },
      guardHostDispatch(AbortSignal.any([signal]), active),
    );
    return current() && typeof answer === "string" ? answer : "failed";
  };
  const deleteLegacy = async (): Promise<Outcome> => {
    // rc.1 has no atomic condition on a landing delete. Re-read on every
    // attempt and refuse the dispatch if the connection has upgraded.
    if (!legacyLandingDeletePending(draftId, operationId)) return "failed";
    const removed = await place.delete(
      draftId,
      guardHostDispatch(AbortSignal.any([signal]), () => current() && legacy()),
    );
    if (!current()) return "failed";
    return removed.deleted ? "deleted" : "absent";
  };
  const run = async (): Promise<Outcome> => {
    if (!current()) return "failed";
    let expectedRevision = landing.boundRevision ?? landing.expectedRevision;
    const unbound = landing.boundRevision === undefined;
    const readLegacy = unbound && route === "legacy" && legacy();
    if (unbound && (outstandingDigest || readLegacy || unnumbered)) {
      const checked = await verifyRead();
      if (typeof checked !== "number") return checked;
      if (!readLegacy || outstandingDigest) expectedRevision = checked;
      if (readLegacy && legacy()) return deleteLegacy();
    }
    return sendChecked(expectedRevision);
  };
  try {
    return "locks" in navigator
      ? await navigator.locks.request(
          "traycer-landing-delete-" + operationId,
          run,
        )
      : await run();
  } catch {
    return "failed";
  }
}
