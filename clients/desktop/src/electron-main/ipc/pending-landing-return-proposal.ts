import { landingReturnSchema } from "@traycer-clients/shared/landing-send-operations";
import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import { parseJsonValue } from "../../ipc-contracts/window-state-parsers";
import { pendingLandingIntroAdmitted } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingSetup } from "./pending-landing-setup";
import {
  pendingLandingRowMatch,
  pendingLandingSandbox,
  type PendingLandingRowMatch,
} from "./pending-landing-row-match";
import { pendingLandingRunExpectation } from "./pending-landing-run-match";
import type { PendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";

// Keep the proof on the returned row, so retiring that row also retires
// the proof. An unacknowledged write has no claim to a competing revision.
function returnedMirror(record: PendingLandingReturnRecord) {
  const source = record.landingSource;
  const sent = source?.sentLanding;
  if (
    !source ||
    !sent ||
    sent.accountId !== record.accountId ||
    sent.hostId !== record.raw.sourceMirrorHostId
  )
    return undefined;
  const { storeId, expectedRevision, baseRevision, outstandingDigest, route } =
    sent.landing;
  if (!storeId || !expectedRevision || route === "foreign") return undefined;
  // Without the attempted write's digest, a prediction cannot prove
  // which editor actually saved the next revision.
  if (
    baseRevision !== undefined &&
    (outstandingDigest
      ? baseRevision + 1 !== expectedRevision
      : baseRevision !== expectedRevision)
  )
    return undefined;
  const marker = landingReturnSchema.safeParse({
    kind: "landing-return-v1",
    draftId: source.draftId,
    hostId: sent.hostId,
    storeId,
    revision: outstandingDigest ? (baseRevision ?? 0) : expectedRevision,
    ...(outstandingDigest
      ? { attempt: { revision: expectedRevision, digest: outstandingDigest } }
      : {}),
  });
  return marker.success ? marker.data : undefined;
}

/** A main-owned proposal whose full projected value is derived from the pending row. */
export function pendingLandingReturnProposal(
  record: PendingLandingReturnRecord,
  draftId: string,
  now: number,
): {
  readonly draft: PerWindowLandingDraft;
  readonly row: PendingLandingRowMatch;
} | null {
  if (
    !Number.isFinite(now) ||
    !pendingLandingIntroAdmitted(record.raw.intro, record.accountId) ||
    pendingLandingRunExpectation(record.raw) === null
  )
    return null;
  const content = parseJsonValue(record.content);
  // A confirmed marked send can go back with no sandbox: its draft keeps none.
  const returnedSandbox =
    record.target === null
      ? null
      : parseJsonValue(pendingLandingSandbox(record));
  const setup = pendingLandingSetup(record.raw);
  if (
    content === undefined ||
    content === null ||
    returnedSandbox === undefined ||
    setup === null
  )
    return null;
  const origin =
    setup.sandboxSetupOrigin === undefined
      ? undefined
      : parseJsonValue(setup.sandboxSetupOrigin);
  const stage =
    setup.sandboxSetupStage === undefined
      ? undefined
      : parseJsonValue(setup.sandboxSetupStage);
  const fix =
    setup.sandboxSetupFixFile === undefined
      ? undefined
      : parseJsonValue(setup.sandboxSetupFixFile);
  if (
    (setup.sandboxSetupOrigin !== undefined && origin === undefined) ||
    (setup.sandboxSetupStage !== undefined && stage === undefined) ||
    (setup.sandboxSetupFixFile !== undefined && fix === undefined)
  )
    return null;
  const deviceOnly = Object.hasOwn(record.raw, "intro")
    ? parseJsonValue({ content, intro: record.raw.intro })
    : undefined;
  if (Object.hasOwn(record.raw, "intro") && deviceOnly === undefined)
    return null;
  const mirror = returnedMirror(record);
  const draft: PerWindowLandingDraft = {
    ...(mirror ? { returnedMirror: mirror } : {}),
    id: draftId,
    content: deviceOnly === undefined ? content : null,
    selection: null,
    lastTouchedAt: now,
    settings: null,
    workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
    workspaceSeedPending: false,
    closed: true,
    ...(returnedSandbox === null ? {} : { returnedSandbox }),
    ...(origin === undefined ? {} : { sandboxSetupOrigin: origin }),
    ...(stage === undefined ? {} : { sandboxSetupStage: stage }),
    ...(fix === undefined ? {} : { sandboxSetupFixFile: fix }),
    ...(deviceOnly === undefined ? {} : { deviceOnly }),
  };
  const row = pendingLandingRowMatch(record, draftId, draft, draft);
  return row === null ? null : { draft, row };
}
