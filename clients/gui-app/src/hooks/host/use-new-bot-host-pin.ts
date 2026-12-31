import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  draftAwaitsSandbox,
  subscribeSandboxStarts,
} from "@/components/host/sandbox-starts";
import { suggestionIsEditable } from "@/lib/sandboxes/sandbox-suggestions";
import { useNewBotHost, readNewBotHost } from "@/hooks/host/use-new-bot-host";
import { readSurfacePinFleet } from "@/lib/host/surface-pin-fleet";
import {
  useSurfacePinFleet,
  type SurfaceHostPin,
  type SurfaceHostPinTier,
} from "@/hooks/host/use-surface-host-pin";
import type { NewBotDraftHost } from "@/lib/composer/new-bot-draft-host";
import type { NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import {
  composerHonorsPin,
  stageHonorsPin,
  taskPinStands,
} from "@/lib/composer/composer-host-snapshot";
import { pickNewBotHost } from "@/lib/composer/new-bot-pick";
import { useHostBinding } from "@/lib/host";
import { useServedByCloud } from "@/lib/host/serving-decision";
import {
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { returnedSandboxFor } from "@/lib/sandboxes/returned-sandbox";
import { isSandboxHostId } from "@/lib/sandboxes/sandbox-host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  useStagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  isNewConversationDraftBegun,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
} from "@/stores/epics/new-conversation-modal-store";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  surfacePinFleetMissing,
  useSurfaceHostSelectionStore,
  type SurfacePinFleetView,
} from "@/stores/host/surface-host-selection-store";

export interface NewBotHostPin extends SurfaceHostPin {
  /** `null` while nothing can take the bot. */
  readonly resolvedFrom: SurfaceHostPinTier | null;
  readonly answer: NewBotHostAnswer;
  /**
   * Nothing can take the bot, by lists that have all answered: the one state
   * in which "New sandbox" may be suggested.
   */
  readonly nothingCanTake: boolean;
}

/**
 * The host of the task's next bot in the New bot dialog: the draft's own,
 * else the task's pin, else `newBotHost`. The first two stay while their host
 * is down, as on the Start page (`composerHonorsPin`): a sandbox that sleeps
 * is staged, and Send waits for a computer.
 *
 * It also keeps the draft's own host. A draft with something in it takes the
 * host the caller named (`namedHostId`) or the task's pin as the person's
 * pick, or holds the rule's answer once that is settled, and an emptied draft
 * lets a held host go. Nothing is held while a sandbox the person asked for
 * is on its way here.
 */
export function useNewBotHostPin(
  epicId: string,
  namedHostId: string | null,
): NewBotHostPin {
  const pinKey = newBotSurfaceKey(epicId);
  const choice = useNewBotHostChoice(epicId);
  const { answer, draft, userId, taskPin, fleet } = choice;
  const { selection, honoredSelection, resolvedHostId } = choice;
  const latchRaw = useSurfaceHostSelectionStore(
    (state) => state.latchOnFirstUse,
  );
  const servedByCloud = useServedByCloud();

  useDropRemovedHost(epicId, selection);
  useDraftHost(epicId, { namedHostId, answer, taskPin, facts: draft, userId });
  useFoldersBack(epicId, draft.foldersKept, {
    onSandbox: honoredSelection === null && answer.onSandbox,
    resolvedHostId: namedHostId ?? resolvedHostId,
  });

  const setSelection = useCallback(
    (next: string | null) => pickNewBotHost(epicId, next),
    [epicId],
  );
  const latchOnFirstUse = useCallback(() => {
    if (resolvedHostId !== null) latchRaw(pinKey, resolvedHostId);
  }, [latchRaw, pinKey, resolvedHostId]);
  return {
    selection,
    honoredSelection,
    setSelection,
    resolvedHostId,
    readResolvedHostId: () => {
      const own =
        draftOf(epicId)?.placedHost?.hostId ??
        useSurfaceHostSelectionStore.getState().selections[pinKey];
      const stageKey = newConversationSurfaceKey(epicId);
      if (
        own !== undefined &&
        composerHonorsPin(stageKey, own, readSurfacePinFleet())
      )
        return own;
      const staged = readStagedSandbox(stageKey);
      return readNewBotHost(
        epicId,
        staged !== null && !suggestionIsEditable(staged),
      ).hostId;
    },
    followingHostId: answer.hostId,
    isPinned: selection !== null,
    latchOnFirstUse,
    computerNeeded: resolvedHostId === null && servedByCloud,
    resolvedFrom: honoredSelection !== null ? "pin" : answer.tier,
    answer,
    nothingCanTake:
      honoredSelection === null &&
      answer.none &&
      fleet.authorityAttached &&
      fleet.membership?.complete === true,
  };
}

/** The host the task's next bot starts on now, apart from any draft of it. */
export function readNextBotHostId(epicId: string): string | null {
  const pin =
    useSurfaceHostSelectionStore.getState().selections[
      newBotSurfaceKey(epicId)
    ];
  return pin !== undefined && taskPinStands(pin, readSurfacePinFleet())
    ? pin
    : readNewBotHost(epicId, false).hostId;
}

/** Where the task's next bot goes, for a surface that only names the host. */
export function useNewBotHostChoice(epicId: string): {
  readonly answer: NewBotHostAnswer;
  readonly draft: DraftFacts;
  readonly userId: string | null;
  readonly taskPin: string | null;
  readonly fleet: SurfacePinFleetView;
  readonly selection: string | null;
  readonly honoredSelection: string | null;
  readonly resolvedHostId: string | null;
} {
  const stageKey = newConversationSurfaceKey(epicId);
  const stage = useStagedSandbox(stageKey);
  const answer = useNewBotHost(
    epicId,
    stage !== null && !suggestionIsEditable(stage),
  );
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const draft = useNewConversationModalStore(
    useShallow((state) =>
      draftFacts(state.draftPatchesByEpicId[epicId], userId),
    ),
  );
  const taskPin = useSurfaceHostSelectionStore(
    (state) => state.selections[newBotSurfaceKey(epicId)] ?? null,
  );
  const fleet = useSurfacePinFleet();
  const selection = draft.ownHostId ?? taskPin;
  const honoredSelection =
    selection !== null && stageHonorsPin(stage, selection, fleet)
      ? selection
      : null;
  return {
    answer,
    draft,
    userId,
    taskPin,
    fleet,
    selection,
    honoredSelection,
    resolvedHostId: honoredSelection ?? answer.hostId,
  };
}

function draftOf(epicId: string): NewConversationModalDraftPatch | undefined {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
}

/**
 * The draft's own host ends. The next one can be a sandbox, which has none of
 * a computer's folders, and a choice of them would hold Send there: they are
 * set aside until the draft is on a computer again (`useFoldersBack`).
 */
function endPlacedHost(epicId: string, hostId: string): void {
  const drafts = useNewConversationModalStore.getState();
  if (!isSandboxHostId(hostId)) drafts.keepWorkspaceAside(epicId);
  drafts.setPlacedHost(epicId, null);
}

/** A host that left the account ends as a choice; one that is down does not. */
function useDropRemovedHost(epicId: string, selection: string | null): void {
  const fleet = useSurfacePinFleet();
  const lifetime = captureAccountWriteLifetime();
  useEffect(() => {
    if (
      selection === null ||
      !accountWriteLifetimeCurrent(lifetime) ||
      !surfacePinFleetMissing(fleet, selection) ||
      !surfacePinFleetMissing(readSurfacePinFleet(), selection)
    )
      return;
    useSurfaceHostSelectionStore.getState().clearPinsForHost(selection);
    if (draftOf(epicId)?.placedHost?.hostId === selection)
      endPlacedHost(epicId, selection);
  }, [epicId, fleet, lifetime, selection]);
}

/** What of a draft bears on its host; a keystroke changes none of it. */
interface DraftFacts {
  readonly occupied: boolean;
  /** A folder or a model of the host shown was chosen for it. */
  readonly choseThere: boolean;
  /** Its message was given back on a sandbox, which its composer stages. */
  readonly returned: boolean;
  readonly ownHostId: string | null;
  readonly held: boolean;
  readonly foldersKept: boolean;
}

function draftFacts(
  draft: NewConversationModalDraftPatch | undefined,
  userId: string | null,
): DraftFacts {
  return {
    occupied: isNewConversationDraftBegun(draft, userId),
    choseThere:
      draft !== undefined &&
      (draft.settings !== null || draft.workspace !== null),
    returned:
      returnedSandboxFor(draft?.returnedSandbox ?? null, userId) !== null,
    ownHostId: draft?.placedHost?.hostId ?? null,
    held: draft?.placedHost?.chosenBy === "hold",
    foldersKept: draft?.keptWorkspace !== undefined,
  };
}

/** A held host ends with the draft's content, or once the task can't use it. */
function endsHold(draft: DraftFacts, answer: NewBotHostAnswer): boolean {
  return (
    draft.held && (!draft.occupied || draft.ownHostId === answer.foreignHostId)
  );
}

/**
 * Whether the draft took the host. One the account no longer has would be
 * dropped again at once (`useDropRemovedHost`), and written again, for ever.
 */
function placeDraft(
  epicId: string,
  fleet: SurfacePinFleetView,
  host: NewBotDraftHost,
): boolean {
  if (surfacePinFleetMissing(fleet, host.hostId)) return false;
  useNewConversationModalStore.getState().setPlacedHost(epicId, host);
  return true;
}

/** The task's pin becomes the draft's own pick. */
function takeTaskPin(
  epicId: string,
  fleet: SurfacePinFleetView,
  taskPin: string,
): void {
  const pinKey = newBotSurfaceKey(epicId);
  const pins = useSurfaceHostSelectionStore.getState();
  // Another draft of the task took it in this commit.
  if (pins.selections[pinKey] !== taskPin) return;
  if (placeDraft(epicId, fleet, { hostId: taskPin, chosenBy: "person" }))
    pins.setSelection(pinKey, null);
}

function useDraftHost(
  epicId: string,
  place: {
    readonly namedHostId: string | null;
    readonly answer: NewBotHostAnswer;
    readonly taskPin: string | null;
    readonly facts: DraftFacts;
    readonly userId: string | null;
  },
): void {
  const { namedHostId, answer, taskPin, facts, userId } = place;
  const stage = useStagedSandbox(newConversationSurfaceKey(epicId));
  const auth = useHostBinding()?.auth ?? null;
  const starting = useSyncExternalStore(subscribeSandboxStarts, () =>
    draftAwaitsSandbox(auth, epicId, null),
  );
  const sandboxAsked =
    starting || (stage !== null && !suggestionIsEditable(stage));
  const lifetime = captureAccountWriteLifetime();
  const fleet = useSurfacePinFleet();

  // The pin of an earlier version stood for the unsent draft too, and is the
  // only record of that draft's host.
  useEffect(() => {
    if (!accountWriteLifetimeCurrent(lifetime)) return;
    const pins = useSurfaceHostSelectionStore.getState();
    const oldKey = newConversationSurfaceKey(epicId);
    const oldPin = pins.selections[oldKey];
    if (oldPin === undefined) return;
    const draft = draftFacts(draftOf(epicId), userId);
    if (draft.occupied && draft.ownHostId === null)
      useNewConversationModalStore
        .getState()
        .setPlacedHost(epicId, { hostId: oldPin, chosenBy: "person" });
    pins.setSelection(oldKey, null);
  }, [epicId, lifetime, userId]);

  useEffect(() => {
    if (!accountWriteLifetimeCurrent(lifetime)) return;
    // The live draft: an effect above may have placed it in this commit.
    const draft = draftFacts(draftOf(epicId), userId);
    if (draft.occupied && namedHostId !== null) {
      placeDraft(epicId, fleet, { hostId: namedHostId, chosenBy: "person" });
      return;
    }
    if (draft.ownHostId !== null && endsHold(draft, answer)) {
      endPlacedHost(epicId, draft.ownHostId);
      return;
    }
    if (!draft.occupied || draft.ownHostId !== null) return;
    if (sandboxAsked || draft.returned) return;
    if (taskPin !== null) {
      takeTaskPin(epicId, fleet, taskPin);
      return;
    }
    if (
      answer.hostId !== null &&
      (answer.settled || (draft.choseThere && answer.holdable))
    )
      placeDraft(epicId, fleet, { hostId: answer.hostId, chosenBy: "hold" });
  }, [
    answer,
    epicId,
    facts,
    fleet,
    lifetime,
    namedHostId,
    sandboxAsked,
    taskPin,
    userId,
  ]);
}

/** Without its row, whether a host is a sandbox is not known. */
function useHostListed(hostId: string | null): boolean {
  return useSyncExternalStore(
    useCallback(
      (onChange: () => void) =>
        hostId === null
          ? () => undefined
          : subscribeHostRowChanged(hostId, onChange),
      [hostId],
    ),
    () => hostId !== null && readHostDirectoryEntry(hostId) !== null,
  );
}

/** Folders set aside are the draft's again once it is on a computer. */
function useFoldersBack(
  epicId: string,
  foldersKept: boolean,
  place: {
    readonly onSandbox: boolean;
    readonly resolvedHostId: string | null;
  },
): void {
  const { onSandbox, resolvedHostId } = place;
  const listed = useHostListed(resolvedHostId);
  useEffect(() => {
    if (
      foldersKept &&
      !onSandbox &&
      resolvedHostId !== null &&
      listed &&
      !isSandboxHostId(resolvedHostId)
    )
      useNewConversationModalStore.getState().restoreKeptWorkspace(epicId);
  }, [epicId, foldersKept, listed, onSandbox, resolvedHostId]);
}
