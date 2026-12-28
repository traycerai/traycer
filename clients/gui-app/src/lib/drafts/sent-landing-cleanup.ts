import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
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

/** Never derive an owner's revision from a later read. A replica has only
 * the submitted content, so bind its first matching cloud revision durably. */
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
  const matchesRead = (content: unknown, readLegacy: boolean) =>
    (!readLegacy && route !== "foreign") ||
    canonicalJsonSha256(content) === landing.contentDigest;
  const verifyRead = async (readLegacy: boolean): Promise<Outcome | number> => {
    const expectedRevision = landing.expectedRevision;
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
      (expectedRevision !== null && row.revision !== expectedRevision) ||
      (outstandingDigest && landingSaveDigest(row) !== outstandingDigest) ||
      !matchesRead(row.portable.content, readLegacy)
    )
      return "conflict";
    return row.revision;
  };
  const needsBinding = route === "legacy" || route === "foreign";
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
  const run = async (): Promise<Outcome> => {
    if (!current()) return "failed";
    let expectedRevision = landing.boundRevision ?? landing.expectedRevision;
    const unbound = landing.boundRevision === undefined;
    const readLegacy = unbound && route === "legacy" && legacy();
    if (outstandingDigest || readLegacy || (unbound && route === "foreign")) {
      const checked = await verifyRead(readLegacy);
      if (typeof checked !== "number") return checked;
      expectedRevision = checked;
      if (readLegacy && legacy()) {
        // rc.1 has no atomic condition on a landing delete. Re-read on every
        // attempt and refuse the dispatch if the connection has upgraded.
        if (!legacyLandingDeletePending(draftId, operationId)) return "failed";
        const removed = await place.delete(
          draftId,
          guardHostDispatch(
            AbortSignal.any([signal]),
            () => current() && legacy(),
          ),
        );
        if (!current()) return "failed";
        return removed.deleted ? "deleted" : "absent";
      }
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
