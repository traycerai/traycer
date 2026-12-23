import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/schemas";
import { landingDraftIntroSchema } from "@traycer-clients/shared/landing-draft-intro";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type { IpcMainInvokeEvent, WebContents, WebFrameMain } from "electron";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import type { MarkedDraftMoveRequest } from "../../ipc-contracts/window-types";
import type { DesktopStateAdmissions } from "../desktop-state/desktop-state-admissions";
import type { DesktopStateService } from "../desktop-state/desktop-state-service";
import type { MarkedMoveWitnessSource } from "../windows/per-window-state";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

// A lost disposition can occupy a slot until document teardown. Refuse
// additional moves at the bound without displacing an unresolved edit.
const MAX_MOVES_PER_DOCUMENT = 8;

interface Attempt {
  readonly frame: WebFrameMain;
  readonly request: MarkedDraftMoveRequest;
  readonly windowId: string;
  readonly accountId: string;
  readonly current: () => boolean;
  readonly dispose: () => void;
  witnessId: string | null;
  finish: "open" | "checking" | "finished";
  returned: boolean;
}

interface MovingDocument {
  readonly attempts: Map<string, Attempt>;
  readonly close: () => void;
  readonly stop: () => void;
}

function observeDocument(sender: WebContents): MovingDocument {
  const attempts = new Map<string, Attempt>();
  const close = (): void => {
    for (const entry of attempts.values()) entry.dispose();
  };
  const navigate = (
    _event: unknown,
    _url: string,
    inPlace: boolean,
    mainFrame: boolean,
  ): void => {
    if (mainFrame && !inPlace) close();
  };
  sender.on("did-start-navigation", navigate);
  sender.on("did-navigate", close);
  sender.on("render-process-gone", close);
  sender.on("destroyed", close);
  return {
    attempts,
    close,
    stop: () => {
      if (sender.isDestroyed()) return;
      sender.removeListener("did-start-navigation", navigate);
      sender.removeListener("did-navigate", close);
      sender.removeListener("render-process-gone", close);
      sender.removeListener("destroyed", close);
    },
  };
}

export type BeginMarkedDraftMove = (
  event: IpcMainInvokeEvent,
  windowId: string,
  request: MarkedDraftMoveRequest,
  bound: () => boolean,
  lifetime: AbortController,
  sourceRetired: boolean,
) =>
  | {
      readonly current: () => boolean;
      readonly witness: (source: MarkedMoveWitnessSource) => string | null;
      readonly returned: () => void;
    }
  | "declined"
  | null;

function validSelection(value: unknown): boolean {
  if (!isFieldRecord(value) || typeof value.followsDefault !== "boolean")
    return false;
  const parsed = chatRunSettingsSchema.safeParse(value.settings);
  return (
    parsed.success &&
    isDeepStrictEqual(value, {
      settings: parsed.data,
      followsDefault: value.followsDefault,
    })
  );
}

async function finishMove(
  bridge: RunnerIpcBridge,
  preferences: DesktopStateService,
  attempt: Attempt,
  completion: unknown,
): Promise<boolean> {
  attempt.finish = "checking";
  try {
    const { windowId, accountId, request } = attempt;
    const { recoveryDraftId, clearRevision } = request;
    if (
      !attempt.current() ||
      attempt.witnessId === null ||
      !isFieldRecord(completion) ||
      completion.witnessId !== attempt.witnessId
    )
      return false;
    const { draft, runSelection } = completion;
    if (
      !isFieldRecord(draft) ||
      draft.id !== recoveryDraftId ||
      (draft.runSettingsKey ?? draft.id) !== recoveryDraftId ||
      draft.closed !== true ||
      draft.content !== null ||
      draft.settings !== null ||
      !isFieldRecord(draft.deviceOnly) ||
      !isFieldRecord(draft.deviceOnly.content) ||
      draft.deviceOnly.content.type !== "doc" ||
      (runSelection !== null && !validSelection(runSelection))
    )
      return false;

    const marker = landingDraftIntroSchema.safeParse(draft.deviceOnly.intro);
    if (
      !marker.success ||
      !isDeepStrictEqual(marker.data, draft.deviceOnly.intro) ||
      (marker.data.accountId !== null && marker.data.accountId !== accountId)
    )
      return false;

    // A fresh create has no transfer epoch. Moving it back to the same
    // window after another transfer still changes the incarnation.
    const admitted = (): boolean => {
      if (attempt.finish !== "checking" || !attempt.current()) return false;
      const row = bridge.perWindowState.checkPendingLandingReturn?.(
        windowId,
        accountId,
        clearRevision,
        recoveryDraftId,
        (durable, live) =>
          isDeepStrictEqual(durable, draft) && isDeepStrictEqual(live, draft),
      );
      return (
        row?.kind === "match" &&
        row.windowId === windowId &&
        row.ownershipEpoch === null &&
        attempt.current()
      );
    };
    const pending = bridge.perWindowState.pendingLandingWrite();
    if (pending !== null) await pending;
    if (!admitted()) return false;
    const matches = (value: unknown): boolean =>
      isDeepStrictEqual(value, runSelection);
    const checkPick = () =>
      preferences.checkPendingLandingRunPick(
        accountId,
        recoveryDraftId,
        clearRevision,
        matches,
      );

    const initial = checkPick();
    if (runSelection === null) return initial === "absent" && attempt.current();
    if (initial !== "absent") return initial === "match" && attempt.current();

    // The allocator did not reserve the settings key. An intervening pick
    // wins, even if it arrives after our initial absence check.
    await preferences.ensurePendingLandingRunPick(
      accountId,
      recoveryDraftId,
      clearRevision,
      admitted,
      runSelection,
      matches,
    );
    return admitted() && checkPick() === "match" && attempt.current();
  } finally {
    attempt.finish = "finished";
    if (attempt.returned) attempt.dispose();
  }
}

export function registerMarkedDraftMoves(
  bridge: RunnerIpcBridge,
  accounts: DesktopStateAdmissions,
  preferences: DesktopStateService,
): BeginMarkedDraftMove {
  const documents = new Map<WebContents, MovingDocument>();
  bridge.disposeFns.push(() => {
    for (const owner of documents.values()) owner.close();
  });
  bridge.handleInvoke(
    RunnerHostInvoke.windowsFinishMarkedDraftMove,
    (event, attemptId: unknown, completion: unknown) => {
      if (typeof attemptId !== "string") return false;
      const attempt = documents.get(event.sender)?.attempts.get(attemptId);
      if (
        attempt === undefined ||
        attempt.frame !== event.senderFrame ||
        attempt.finish !== "open"
      )
        return false;
      return finishMove(bridge, preferences, attempt, completion);
    },
  );

  return (event, windowId, request, bound, lifetime, sourceRetired) => {
    const { sender, senderFrame: frame } = event;
    // A duplicate may already have moved. Only attest a new refusal after
    // ruling out an outstanding attempt with either of these identities.
    const previous = documents.get(sender);
    if (previous !== undefined) {
      for (const entry of previous.attempts.values()) {
        if (!entry.current()) entry.dispose();
        else if (
          entry.request.attemptId === request.attemptId ||
          entry.request.recoveryDraftId === request.recoveryDraftId
        )
          return null;
      }
      if (previous.attempts.size >= MAX_MOVES_PER_DOCUMENT) return "declined";
    }
    const { accountId } = accounts.current();
    if (
      sourceRetired ||
      accountId === null ||
      frame === null ||
      frame === undefined ||
      sender.isDestroyed() ||
      sender.mainFrame !== frame ||
      bridge.perWindowState.checkPendingLandingReturn === undefined
    )
      return "declined";
    const owner = documents.get(sender) ?? observeDocument(sender);
    documents.set(sender, owner);

    // Only the original document and admitted source can attest a save.
    // The destination may already have rolled the forward move back.
    const current = (): boolean =>
      owner.attempts.get(request.attemptId) === attempt &&
      !sender.isDestroyed() &&
      sender.mainFrame === frame &&
      bridge.windowRegistry.getRecordByWebContentsId(sender.id)?.windowId ===
        windowId &&
      bound() &&
      preferences.publishedClearRevision() === request.clearRevision;
    const dispose = (): void => {
      if (owner.attempts.get(request.attemptId) !== attempt) return;
      owner.attempts.delete(request.attemptId);
      if (owner.attempts.size === 0) {
        documents.delete(sender);
        owner.stop();
      }
      lifetime.abort();
    };
    const attempt: Attempt = {
      frame,
      request,
      windowId,
      accountId,
      current,
      dispose,
      witnessId: null,
      finish: "open",
      returned: false,
    };
    owner.attempts.set(request.attemptId, attempt);
    return {
      current: () =>
        current() && (attempt.finish === "open" || attempt.witnessId !== null),
      witness: (source) => {
        if (!current()) return null;
        // The destination can return the row before the forward write publishes.
        // An already issued witness can be repeated but never reopened.
        if (
          source === "notice" ||
          (source === "return" && attempt.witnessId === null)
        ) {
          if (attempt.finish !== "open") return null;
          attempt.witnessId ??= randomUUID();
        }
        return attempt.witnessId;
      },
      returned: () => {
        attempt.returned = true;
        // The source may already be waiting for the admitted settings write.
        if (
          attempt.witnessId === null ||
          attempt.finish === "finished" ||
          !current()
        )
          dispose();
      },
    };
  };
}
