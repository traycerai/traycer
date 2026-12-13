import { useCallback, useEffect, useMemo, useRef } from "react";
import { useStoreWithEqualityFn } from "zustand/traditional";
import {
  markReturnedSandboxRestored,
  onReturnedSandboxSuperseded,
  returnedSandboxFor,
  sameReturnedSandbox,
  sameStoredReturnedSandbox,
  stagedTargetToJson,
  stageIsReturnedSandbox,
  takeReturnedSandboxRestored,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import { useAuthStore } from "@/stores/auth/auth-store";
import { sandboxSetupStageTarget } from "@/lib/sandboxes/sandbox-setup-draft-stage";
import {
  readStagedSandbox,
  savedComposerCreate,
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
  useReturnedSandboxStage(surfaceKey, {
    returned,
    read,
    forget,
    setup: null,
    draftId: null,
  });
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
 * The landing composer: stages its open draft's returned sandbox, or a setup
 * draft's sandbox when none applies. Only the `active` one acts: retained
 * drafts share the window's surface.
 */
export function useLandingReturnedSandbox(
  surfaceKey: string,
  draftId: string | null,
  active: boolean,
): void {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const returned = useStoreWithEqualityFn(
    useLandingDraftStore,
    (state) => landingReturnedSandbox(state.drafts, draftId, userId),
    sameStoredReturnedSandbox,
  );
  const read = useCallback(
    () =>
      landingReturnedSandbox(
        useLandingDraftStore.getState().drafts,
        draftId,
        signedInUserId(),
      ),
    [draftId],
  );
  const forget = useCallback(() => {
    if (draftId !== null)
      useLandingDraftStore.getState().setDraftReturnedSandbox(draftId, null);
  }, [draftId]);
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
    draftId,
    returned,
    read,
    forget,
    setup,
  });
}

function recoverableCreate(
  surfaceKey: string,
  draftId: string | null,
  returned: StoredReturnedSandbox | null,
  expected: StagedSandboxTarget | null,
): StagedSandbox | null {
  if (returned !== null && returned.clientRequestId !== null) return null;
  const saved = savedComposerCreate(surfaceKey, draftId);
  if (saved === null) return null;
  const matches =
    expected === null
      ? draftId !== null
      : sameSavedPick(saved.target, expected);
  return matches ? saved : null;
}

/** A blank setup name is resolved once when the draft first creates. */
function sameSavedPick(
  saved: StagedSandboxTarget,
  expected: StagedSandboxTarget,
): boolean {
  const target =
    expected.kind === "new" && expected.name.trim() === ""
      ? { ...expected, name: saved.name }
      : expected;
  return (
    JSON.stringify(stagedTargetToJson(target)) ===
    JSON.stringify(stagedTargetToJson(saved))
  );
}

function untouchedSetup(
  stage: StagedSandbox,
  expected: StagedSandboxTarget | null,
): boolean {
  return (
    expected !== null &&
    stage.phase === "staged" &&
    stage.clientRequestId === null &&
    !stage.sendTaken &&
    !stage.openTerminal &&
    sameSavedPick(stage.target, expected)
  );
}

/** Another tab may have started this setup while this window still holds
 * its untouched pick. Adopt the key synchronously with the completed scan,
 * including a scan retried by this very press. */
function followSavedCreate(
  surfaceKey: string,
  draftId: string | null,
  expected: StagedSandboxTarget | null,
  saved: StagedSandbox | null,
): () => void {
  let installed = readStagedSandbox(surfaceKey);
  let recovered = saved !== null;
  const stop = useStagedSandboxStore.persist.onFinishHydration(() => {
    if (recovered) return;
    const current = readStagedSandbox(surfaceKey);
    if (
      current === null ? installed !== null : !untouchedSetup(current, expected)
    )
      return;
    const next = recoverableCreate(surfaceKey, draftId, null, expected);
    if (next === null) return;
    useStagedSandboxStore.getState().restore(surfaceKey, next);
    installed = readStagedSandbox(surfaceKey);
    recovered = true;
  });
  return () => {
    stop();
    // A send or a new pick replaces this projection. Only detach the
    // original projection, leaving its draft's saved key alone.
    if (
      !recovered ||
      installed === null ||
      readStagedSandbox(surfaceKey) !== installed
    )
      return;
    useStagedSandboxStore.setState(({ bySurface }) => {
      const next = { ...bySurface };
      delete next[surfaceKey];
      return { bySurface: next };
    });
  };
}

function installSavedOrSetup(
  surfaceKey: string,
  draftId: string | null,
  expected: StagedSandboxTarget | null,
  saved: StagedSandbox | null,
): (() => void) | undefined {
  const staged = useStagedSandboxStore.getState();
  if (saved !== null) staged.restore(surfaceKey, saved);
  else if (expected !== null && readStagedSandbox(surfaceKey) === null)
    staged.stage(surfaceKey, expected);
  else if (expected === null && useStagedSandboxStore.persist.hasHydrated())
    return undefined;
  return followSavedCreate(surfaceKey, draftId, expected, saved);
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
    readonly draftId: string | null;
    readonly returned: StoredReturnedSandbox | null;
    readonly read: () => StoredReturnedSandbox | null;
    readonly forget: () => void;
    readonly setup: SetupStageFallback | null;
  },
): void {
  const { returned, read, forget, setup, draftId } = destination;
  useEffect(() => {
    if (surfaceKey === null) return;
    return onReturnedSandboxSuperseded(surfaceKey, forget);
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
    if (surfaceKey === null) return;
    const staged = useStagedSandboxStore.getState();
    const expected = returned?.target ?? setup?.read() ?? null;
    const live = readStagedSandbox(surfaceKey);
    if (live !== null && (setup === null || !untouchedSetup(live, expected)))
      return;
    const saved = recoverableCreate(surfaceKey, draftId, returned, expected);
    if (saved !== null || returned === null)
      return installSavedOrSetup(surfaceKey, draftId, expected, saved);
    if (!sameReturnedSandbox(read(), returned)) return;
    staged.stage(surfaceKey, returned.target);
    if (returned.clientRequestId !== null)
      staged.report(surfaceKey, {
        clientRequestId: returned.clientRequestId,
        keptCreateRequestId: returned.clientRequestId,
      });
    markReturnedSandboxRestored(surfaceKey, returned);
  }, [draftId, read, returned, setup, surfaceKey, teardowns]);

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
      forget();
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
