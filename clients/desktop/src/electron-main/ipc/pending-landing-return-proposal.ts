import type { PerWindowLandingDraft } from "../../ipc-contracts/window-types";
import { parseJsonValue } from "../../ipc-contracts/window-state-parsers";
import { pendingLandingChatCards } from "@/lib/sandboxes/pending-landing-issue-record";
import { pendingLandingIntroAdmitted } from "@/lib/sandboxes/pending-landing-marker";
import { pendingLandingSetup } from "./pending-landing-setup";
import {
  pendingLandingRowMatch,
  pendingLandingWholeContent,
  type PendingLandingRowMatch,
} from "./pending-landing-row-match";
import { pendingLandingRunExpectation } from "./pending-landing-run-match";
import type { PendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";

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
    pendingLandingRunExpectation(record.settings) === null
  )
    return null;
  const cards = pendingLandingChatCards(record.raw.request);
  if (cards === null) return null;
  const content = parseJsonValue(
    cards === undefined
      ? record.content
      : pendingLandingWholeContent(record, cards),
  );
  // A confirmed marked send can go back with no sandbox: its draft keeps none.
  const returnedSandbox =
    record.target === null
      ? null
      : parseJsonValue({
          target: record.target,
          clientRequestId: record.clientRequestId,
          userId: record.accountId,
        });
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
  const draft: PerWindowLandingDraft = {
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
