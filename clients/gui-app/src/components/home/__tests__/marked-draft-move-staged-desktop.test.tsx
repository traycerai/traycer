import {
  landingMocks,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import {
  ACCOUNT,
  attachMoves,
  DESTINATION,
  guardPhases,
  ownedBy,
  seedMarkedDraft,
  SOURCE,
  watchMoveEnds,
  windowsBridge,
} from "./marked-draft-move-desktop.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import { useDraftOpenInNewWindowFlow } from "@/components/layout/hooks/use-draft-open-in-new-window";
import { returnedSandboxToJson, storeReturnedSandbox } from "@/lib/sandboxes/returned-sandbox";
import {
  readStagedSandbox,
  stagedSandboxMoveInFlight,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const SECOND_DESTINATION = "w3";
const RETURNED_TOAST = "Couldn't open a new window. The draft was returned.";

function rowsOf(id: string) {
  return useLandingDraftStore.getState().drafts.filter((draft) => draft.id === id);
}

describe("a marked draft move through the hook", () => {
  setupLandingComposerActions();

  it.for([
    { name: "the rollback notice arrives before the answer", noticeFirst: true },
    { name: "the answer arrives before the rollback notice", noticeFirst: false },
  ])("returns the draft with its stage when $name, and a second move releases the stage", async ({ noticeFirst }, { signal }) => {
    const at = guardPhases(signal);
    landingMocks.imagePartition = SOURCE;
    const bound = await openBoundLandingWindow(signal, ACCOUNT, SOURCE, null, true);
    const { desktop } = bound;
    const owned = ownedBy(bound, signal);
    try {
      at("stage");
      const { id } = await seedMarkedDraft(bound, owned);
      // Real store actions: `stage` picks the target and `begin` mints the
      // create key. No create runs, so no tracked create is attached.
      const surfaceKey = landingDraftOwnSurfaceKey(id);
      onTestFinished(() => useStagedSandboxStore.getState().clear(surfaceKey));
      useStagedSandboxStore.getState().stage(surfaceKey, STAGED_NEW_TARGET);
      const clientRequestId = useStagedSandboxStore.getState().begin(surfaceKey, true, 1, false);
      if (clientRequestId === null) throw new Error("the stage has no create key");
      // The hold lives on this exact stage, so the stage must come back as the
      // same object for "not in flight" to mean the hold was released.
      const staged = readStagedSandbox(surfaceKey);
      expect(staged).toMatchObject({ target: STAGED_NEW_TARGET, clientRequestId });
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
      const destination = storeReturnedSandbox({ target: STAGED_NEW_TARGET, clientRequestId });

      const transport = attachMoves(bound, [
        { window: DESTINATION, fails: true, holdAnswer: noticeFirst },
        { window: SECOND_DESTINATION, fails: false, holdAnswer: false },
      ]);
      const first = transport.attempts.at(0);
      const second = transport.attempts.at(1);
      if (first === undefined || second === undefined) throw new Error("missing planned move");
      const bridge = windowsBridge(SOURCE, transport);
      const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
      bound.beforeClose(() => hook.unmount());
      const [firstEnd, secondEnd] = watchMoveEnds();
      const accepted = (attempt: typeof first, end: Promise<void>) =>
        owned(Promise.race([
          attempt.accepted,
          end.then(() => { throw new Error("move ended before destination load"); }),
        ]));

      at("first move");
      desktop.hold(SOURCE);
      hook.result.current.requestOpenInNewWindow({ draftId: id });
      await accepted(first, firstEnd);
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
      const forwardEpoch = desktop.disk.durableWindowSnapshots()?.[first.window]?.landingDrafts
        .find((draft) => draft.id === id)?.ownershipEpoch;
      expect(typeof forwardEpoch).toBe("string");
      act(() => desktop.deliver(SOURCE));
      if (!noticeFirst) desktop.hold(SOURCE);
      first.release();
      if (noticeFirst) {
        await owned(first.replied);
        expect(rowsOf(id)).toHaveLength(1);
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
        first.answer();
      }
      await owned(firstEnd);
      if (!noticeFirst) {
        expect(rowsOf(id)).toHaveLength(0);
        expect(readStagedSandbox(surfaceKey)).toBe(staged);
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
        act(() => desktop.deliver(SOURCE));
      }

      at("rolled back");
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(RETURNED_TOAST);
      expect(readStagedSandbox(surfaceKey)).toBe(staged);
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
      const restored = rowsOf(id);
      expect(restored).toHaveLength(1);
      const restoredEpoch = restored[0]?.ownershipEpoch;
      expect(typeof restoredEpoch).toBe("string");
      expect(restoredEpoch).not.toBe(forwardEpoch);
      expect(restored[0]?.returnedSandbox).toEqual(destination);

      at("second move");
      desktop.hold(SOURCE);
      hook.result.current.requestOpenInNewWindow({ draftId: id });
      await accepted(second, secondEnd);
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
      act(() => desktop.deliver(SOURCE));
      second.release();
      await owned(secondEnd);

      at("moved");
      expect(transport.requests).toHaveLength(2);
      expect(transport.requests.at(1)?.ownershipEpoch).toBe(restoredEpoch);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(readStagedSandbox(surfaceKey)).toBeNull();
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
      await owned(desktop.disk.flush());
      expect(desktop.disk.durableWindowSnapshots()?.[SECOND_DESTINATION]?.landingDrafts
        .find((draft) => draft.id === id)).toMatchObject({ returnedSandbox: returnedSandboxToJson(destination) });
      at("done");
    } finally {
      await bound.close(true);
    }
  });
});
