import { useCallback, useEffect, useMemo, useRef } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import {
  markReturnedSandboxRestored,
  onReturnedSandboxSuperseded,
  returnedSandboxFor,
  sameReturnedSandbox,
  sameStoredReturnedSandbox,
  stageIsReturnedSandbox,
  takeReturnedSandboxRestored,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import { supersedePendingLandingSandbox } from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readTerminalRequest,
  releaseTerminalRequestLive,
  swapTerminalRequest,
} from "@/lib/sandboxes/pending-stage-storage";
import {
  confirmSandboxPick,
  suggestionIsEditable,
} from "@/lib/sandboxes/sandbox-suggestions";
import { stageIsRestingPick } from "@/hooks/sandboxes/use-task-sandbox-placement";
import { sandboxSetupStageTarget } from "@/lib/sandboxes/sandbox-setup-draft-stage";
import {
  readStagedSandbox,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  followSandboxSetupStage,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

function signedInUserId(): string | null {
  return useAuthStore.getState().contextMetadata?.userId ?? null;
}

function taskReturnedSandbox(
  epicId: string,
  userId: string | null,
): StoredReturnedSandbox | null {
  return returnedSandboxFor(
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
      ?.returnedSandbox ?? null,
    userId,
  );
}

/**
 * The task's new-agent composer, unnamed: stages its draft's returned
 * sandbox. A modal that names its host (`hostId`) stages nothing.
 */
export function useNewConversationReturnedSandbox(
  epicId: string,
  hostId: string | null,
): void {
  const surfaceKey = hostId === null ? newConversationSurfaceKey(epicId) : null;
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const returned = useStoreWithEqualityFn(
    useNewConversationModalStore,
    (state) =>
      returnedSandboxFor(
        state.draftPatchesByEpicId[epicId]?.returnedSandbox ?? null,
        userId,
      ),
    sameStoredReturnedSandbox,
  );
  const read = useCallback(
    () => taskReturnedSandbox(epicId, signedInUserId()),
    [epicId],
  );
  const forget = useCallback(
    () =>
      useNewConversationModalStore.getState().setReturnedSandbox(epicId, null),
    [epicId],
  );
  useReturnedSandboxStage(surfaceKey, { returned, read, forget, setup: null });
}

function landingReturnedSandbox(
  drafts: ReadonlyArray<{
    readonly id: string;
    readonly returnedSandbox: StoredReturnedSandbox | null;
  }>,
  draftId: string | null,
  userId: string | null,
): StoredReturnedSandbox | null {
  if (draftId === null) return null;
  return returnedSandboxFor(
    drafts.find((draft) => draft.id === draftId)?.returnedSandbox ?? null,
    userId,
  );
}

/**
 * A draft the app opened to set up an environment (`sandboxSetupStage`): the
 * restore's fallback when no returned sandbox applies. It stages for any
 * signed-in account with a fresh create key, and follows the person's pick.
 */
interface SetupStageFallback {
  readonly target: StagedSandboxTarget;
  readonly read: () => StagedSandboxTarget | null;
  /** The stage moved to `target` while shown; `null` when it left. */
  readonly follow: (target: StagedSandboxTarget | null) => void;
}

function landingSetupTarget(
  drafts: ReadonlyArray<LandingDraftTab>,
  draftId: string | null,
  userId: string | null,
): StagedSandboxTarget | null {
  if (draftId === null) return null;
  const record = drafts.find(
    (draft) => draft.id === draftId,
  )?.sandboxSetupStage;
  return record === undefined ? null : sandboxSetupStageTarget(record, userId);
}

/**
 * The landing composer: stages its open draft's returned sandbox, else the
 * terminal request the draft saved (`readTerminalRequest`), else a setup
 * draft's sandbox. Only the `active` one acts: retained drafts share the
 * window's surface.
 */
export function useLandingReturnedSandbox(
  surfaceKey: string,
  draftId: string | null,
  active: boolean,
): void {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const given = useStoreWithEqualityFn(
    useLandingDraftStore,
    (state) => landingReturnedSandbox(state.drafts, draftId, userId),
    sameStoredReturnedSandbox,
  );
  // Read for the draft shown, and again each time it is shown or the account
  // changes (a teardown comes only with one): a retained draft reads nothing.
  const saved = useMemo(
    () =>
      active && draftId !== null ? readTerminalRequest(userId, draftId) : null,
    [active, draftId, userId],
  );
  const returned = given ?? saved;
  const read = useCallback(() => {
    const signedIn = signedInUserId();
    const drafts = useLandingDraftStore.getState().drafts;
    return (
      landingReturnedSandbox(drafts, draftId, signedIn) ??
      (draftId === null ? null : readTerminalRequest(signedIn, draftId))
    );
  }, [draftId]);
  const forget = useCallback(
    (reason: "picked" | "left") => {
      if (draftId === null) return;
      if (reason === "picked") supersedePendingLandingSandbox(draftId);
      useLandingDraftStore.getState().setDraftReturnedSandbox(draftId, null);
      // A pick in its place replaces the restored terminal request. This
      // surface's own run lets go first; another window's live run keeps it.
      const owner = saved?.userId ?? null;
      if (saved === null || owner === null) return;
      void releaseTerminalRequestLive(surfaceKey, null).then(() =>
        swapTerminalRequest(owner, draftId, saved, null),
      );
    },
    [draftId, saved, surfaceKey],
  );
  const setupTarget = useLandingDraftStore((state) =>
    landingSetupTarget(state.drafts, draftId, userId),
  );
  const setup = useMemo(
    (): SetupStageFallback | null =>
      draftId === null || setupTarget === null
        ? null
        : {
            target: setupTarget,
            read: () =>
              landingSetupTarget(
                useLandingDraftStore.getState().drafts,
                draftId,
                signedInUserId(),
              ),
            follow: (target) =>
              followSandboxSetupStage(draftId, target, signedInUserId()),
          },
    [draftId, setupTarget],
  );
  useReturnedSandboxStage(active ? surfaceKey : null, {
    returned,
    read,
    forget,
    setup,
  });
}

const keepTerminalRequest = (): void => undefined;

/**
 * A task tab's terminal picker: stages the tab's saved terminal request
 * (`readTerminalRequest`) while it holds no stage of its own, so a repeated
 * Open terminal after a restart sends the same create key. A pick in its
 * place, a handoff or a close ends that request in the staged store.
 */
export function useTaskTerminalRequest(surfaceKey: string): void {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const returned = useMemo(
    () => readTerminalRequest(userId, surfaceKey),
    [surfaceKey, userId],
  );
  const read = useCallback(
    () => readTerminalRequest(signedInUserId(), surfaceKey),
    [surfaceKey],
  );
  useReturnedSandboxStage(surfaceKey, {
    returned,
    read,
    forget: keepTerminalRequest,
    setup: null,
  });
}

/**
 * The only thing that stages a draft's returned sandbox, or a setup draft's
 * sandbox (`setup`) when no returned sandbox applies: a give-back writes the
 * draft's record and nothing else. Puts it on the composer when the
 * draft is shown (opened, or after a reload) and the composer holds no
 * stage: its Send goes to that sandbox again, with the same create key. A
 * stage of the composer's own always wins. Any pick in the composer's picker
 * forgets the returned sandbox, and so does its stage leaving the composer
 * (sent, or replaced); a teardown taking every stage is neither, and the
 * stage is put back. The restored stage leaves with its draft: when the
 * composer stops showing the draft, it takes the stage off the surface and
 * the draft keeps it, to restore when it is shown again. `surfaceKey` is null
 * while the composer is inactive.
 */
function useReturnedSandboxStage(
  surfaceKey: string | null,
  destination: {
    readonly returned: StoredReturnedSandbox | null;
    readonly read: () => StoredReturnedSandbox | null;
    readonly forget: (reason: "picked" | "left") => void;
    readonly setup: SetupStageFallback | null;
  },
): void {
  const { returned, read, forget, setup } = destination;
  useEffect(() => {
    if (surfaceKey === null) return;
    return onReturnedSandboxSuperseded(surfaceKey, () => forget("picked"));
  }, [forget, surfaceKey]);

  useEffect(() => {
    if (surfaceKey === null || returned === null) return;
    const installed = returned;
    return () => {
      // Runs before the next shown draft installs its own. Goes by what this
      // draft restored, not by the store: a deleted draft, or an account
      // switch, has already taken the draft's record away. Only a stage this
      // draft restored is released: a pick has dropped the mark, and one a
      // send or create has taken up is left to it.
      const restored = takeReturnedSandboxRestored(surfaceKey, installed);
      const stage = readStagedSandbox(surfaceKey);
      if (
        restored &&
        stage?.phase === "staged" &&
        stageIsReturnedSandbox(stage, installed)
      )
        useStagedSandboxStore.getState().clear(surfaceKey);
    };
  }, [returned, surfaceKey]);

  // A teardown (`clearAll`, an account change) takes every stage, and may run
  // after this composer installed: the install runs again after it.
  const teardowns = useStagedSandboxStore((state) => state.teardowns);
  useEffect(() => {
    // The live stores, not this render's: another composer or a pick may
    // have moved since. Only a stage nobody picked there gives way to the
    // returned sandbox: a pool suggestion, or the picked one asleep.
    if (surfaceKey === null) return;
    const existing = readStagedSandbox(surfaceKey);
    if (
      existing !== null &&
      (returned === null ||
        !(suggestionIsEditable(existing) || stageIsRestingPick(existing)))
    )
      return;
    const staged = useStagedSandboxStore.getState();
    if (returned === null) {
      // A setup draft's sandbox, fresh: its create key is the next send's.
      const target = setup?.read() ?? null;
      if (target !== null) staged.stage(surfaceKey, target);
      return;
    }
    if (!sameReturnedSandbox(read(), returned)) return;
    // The draft's own choice from here on, also where it began as a suggestion.
    confirmSandboxPick(returned.target);
    staged.stage(surfaceKey, returned.target);
    if (returned.clientRequestId !== null)
      staged.report(surfaceKey, {
        clientRequestId: returned.clientRequestId,
        keptCreateRequestId: returned.clientRequestId,
        ...(returned.createTaskId === undefined
          ? {}
          : { createTaskId: returned.createTaskId }),
      });
    markReturnedSandboxRestored(surfaceKey, returned);
  }, [read, returned, setup, surfaceKey, teardowns]);

  const stage = useStagedSandbox(surfaceKey ?? "");
  const previousRef = useRef<{
    readonly surfaceKey: string | null;
    readonly stage: StagedSandbox | null;
    readonly teardowns: number;
  }>({ surfaceKey, stage: null, teardowns });
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = { surfaceKey, stage, teardowns };
    // A stage a teardown took was neither sent nor replaced: the draft keeps
    // its destination, and the install above puts it back.
    if (surfaceKey === null || previous.teardowns !== teardowns) return;
    if (
      returned !== null &&
      stageIsReturnedSandbox(previous.stage, returned) &&
      !stageIsReturnedSandbox(stage, returned)
    )
      forget("left");
    // A setup draft follows the person's pick of another sandbox, and stops
    // coming back staged once a pick of a computer, a send or a handoff takes
    // its stage. A stage put on an empty surface is a restore, not a pick.
    if (
      setup !== null &&
      previous.surfaceKey === surfaceKey &&
      previous.stage !== null &&
      previous.stage.target !== stage?.target
    )
      setup.follow(stage?.target ?? null);
  }, [forget, returned, setup, stage, surfaceKey, teardowns]);
}
