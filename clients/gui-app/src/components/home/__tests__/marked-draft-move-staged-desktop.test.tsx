// A refused move discards its staged image handoff database.
import "fake-indexeddb/auto";
import {
  landingMocks,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import {
  ACCOUNT,
  attachMoves,
  DESTINATION,
  guardPhases,
  holdMoveAdmission,
  INITIAL,
  mountMarkedEditor,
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
import {
  returnedSandboxToJson,
  storeReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import {
  readStagedSandbox,
  stagedSandboxMoveInFlight,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  followStartPageOpenings,
  markStartPageSending,
  openStartPageChat,
} from "@/lib/sandboxes/start-page-opening";
import { beginMarkedDraftMove } from "@/lib/windows/marked-draft-move";
import {
  clearOpeningSends,
  holdStartPageText,
  readStartPageOpening,
} from "@/stores/sandboxes/opening-send-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

// The next staging runs `fail` instead, once; otherwise the real staging runs.
const staging = vi.hoisted((): { fail: (() => Promise<void>) | null } => ({
  fail: null,
}));
vi.mock("@/lib/composer/landing-image-move", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/landing-image-move")>();
  return {
    ...actual,
    stageDraftImageHandoff: (
      draftId: string,
      hashes: ReadonlyArray<string>,
    ): Promise<void> => {
      const fail = staging.fail;
      staging.fail = null;
      return fail === null
        ? actual.stageDraftImageHandoff(draftId, hashes)
        : fail();
    },
  };
});

const SECOND_DESTINATION = "w3";
const RETURNED_TOAST = "Couldn't open a new window. The draft was returned.";
const HELD_TOAST = "Couldn't verify the draft move or save all edits.";
const TYPED_NEXT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "the tests too" }] },
  ],
};

function rowsOf(id: string) {
  return useLandingDraftStore
    .getState()
    .drafts.filter((draft) => draft.id === id);
}

function stageForMove(id: string) {
  const surfaceKey = landingDraftOwnSurfaceKey(id);
  onTestFinished(() => useStagedSandboxStore.getState().clear(surfaceKey));
  // Mint a real request key without dispatching a create.
  useStagedSandboxStore.getState().stage(surfaceKey, STAGED_NEW_TARGET);
  const clientRequestId = useStagedSandboxStore
    .getState()
    .begin(surfaceKey, true, 1, false);
  if (clientRequestId === null) throw new Error("the stage has no create key");
  // The hold belongs to this exact stage. A replacement would also look unlocked.
  const staged = readStagedSandbox(surfaceKey);
  expect(staged).toMatchObject({ target: STAGED_NEW_TARGET, clientRequestId });
  expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
  const destination = storeReturnedSandbox({
    target: STAGED_NEW_TARGET,
    clientRequestId,
    createAccount: { type: "PERSONAL" },
  });
  return { surfaceKey, staged, destination, clientRequestId };
}

/** Send was pressed, its stage took the message, and more was typed. */
function startWaits(id: string): string {
  onTestFinished(followStartPageOpenings());
  onTestFinished(clearOpeningSends);
  const surfaceKey = landingDraftOwnSurfaceKey(id);
  onTestFinished(() => useStagedSandboxStore.getState().clear(surfaceKey));
  const stages = useStagedSandboxStore.getState();
  stages.stage(surfaceKey, STAGED_NEW_TARGET);
  stages.report(surfaceKey, {
    phase: "creating",
    ownerId: id,
    sendTaken: true,
  });
  openStartPageChat({
    draftId: id,
    content: INITIAL,
    settings: PICKED_SETTINGS,
  });
  holdStartPageText(id, { typed: TYPED_NEXT });
  return surfaceKey;
}

describe("a marked draft move through the hook", () => {
  setupLandingComposerActions();

  it.for([
    {
      name: "the rollback notice arrives before the answer",
      noticeFirst: true,
    },
    {
      name: "the answer arrives before the rollback notice",
      noticeFirst: false,
    },
  ])(
    "returns the draft with its stage when $name, and a second move releases the stage",
    async ({ noticeFirst }, { signal }) => {
      const at = guardPhases(signal);
      landingMocks.imagePartition = SOURCE;
      const bound = await openBoundLandingWindow(signal, {
        accountId: ACCOUNT,
        windowId: SOURCE,
        directory: null,
        bindSends: true,
      });
      const { desktop } = bound;
      const owned = ownedBy(bound, signal);
      try {
        at("stage");
        const { id } = await seedMarkedDraft(bound, owned);
        const { surfaceKey, staged, destination } = stageForMove(id);

        const transport = attachMoves(bound, [
          {
            window: DESTINATION,
            fails: true,
            holdAnswer: noticeFirst,
            failsBeforeLoad: false,
          },
          {
            window: SECOND_DESTINATION,
            fails: false,
            holdAnswer: false,
            failsBeforeLoad: false,
          },
        ]);
        const first = transport.attempts.at(0);
        const second = transport.attempts.at(1);
        if (first === undefined || second === undefined)
          throw new Error("missing planned move");
        const bridge = windowsBridge(SOURCE, transport);
        const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
        bound.beforeClose(() => hook.unmount());
        const [firstEnd, secondEnd] = watchMoveEnds();
        const accepted = (attempt: typeof first, end: Promise<void>) =>
          owned(
            Promise.race([
              attempt.accepted,
              end.then(() => {
                throw new Error("move ended before destination load");
              }),
            ]),
          );

        at("first move");
        desktop.hold(SOURCE);
        hook.result.current.requestOpenInNewWindow({ draftId: id });
        await accepted(first, firstEnd);
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
        const forwardEpoch = desktop.disk
          .durableWindowSnapshots()
          ?.[first.window]?.landingDrafts.find(
            (draft) => draft.id === id,
          )?.ownershipEpoch;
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
        expect(
          desktop.disk
            .durableWindowSnapshots()
            ?.[SECOND_DESTINATION]?.landingDrafts.find(
              (draft) => draft.id === id,
            ),
        ).toMatchObject({
          returnedSandbox: returnedSandboxToJson(destination),
        });
        at("done");
      } finally {
        await bound.close(true);
      }
    },
  );

  it.for([
    "forward notice received",
    "deferred transfer",
    "unbound destination",
    "a late edit replaces the source snapshot",
  ] as const)(
    "releases the sandbox only for a proven return when the destination closes before the reply (%s)",
    async (order, { signal }) => {
      const at = guardPhases(signal);
      landingMocks.imagePartition = SOURCE;
      const bound = await openBoundLandingWindow(signal, {
        accountId: ACCOUNT,
        windowId: SOURCE,
        directory: null,
        bindSends: true,
      });
      const { desktop } = bound;
      const owned = ownedBy(bound, signal);
      try {
        at("stage");
        const { id } = await seedMarkedDraft(bound, owned);
        const { surfaceKey, staged, destination, clientRequestId } =
          stageForMove(id);
        const mounted =
          order === "a late edit replaces the source snapshot"
            ? await mountMarkedEditor(bound, signal, id)
            : null;
        const transport = attachMoves(bound, [
          {
            window: DESTINATION,
            fails: false,
            holdAnswer: true,
            failsBeforeLoad: false,
          },
        ]);
        const attempt = transport.attempts.at(0);
        if (attempt === undefined) throw new Error("missing planned move");
        const admission = Promise.withResolvers<() => void>();
        const bridge = windowsBridge(SOURCE, {
          request: (draftId, admissionId, marked) => {
            // The stage and its returned choice must reach main before the ledger is held.
            if (order === "deferred transfer")
              admission.resolve(holdMoveAdmission(bound, id));
            return transport.request(draftId, admissionId, marked);
          },
          finish: transport.finish,
        });
        const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
        bound.beforeClose(() => hook.unmount());
        const [moveEnd] = watchMoveEnds();
        at("destination loads");
        if (order === "unbound destination" || mounted !== null)
          desktop.hold(SOURCE);
        hook.result.current.requestOpenInNewWindow({ draftId: id });
        await owned(
          Promise.race([
            attempt.accepted,
            moveEnd.then(() => {
              throw new Error("move ended before destination load");
            }),
          ]),
        );
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);

        if (order !== "unbound destination") {
          const accounts = bound.preferences.admissions;
          const { admissionId, clearRevision } = accounts.current();
          expect(
            accounts.bind(
              DESTINATION,
              admissionId,
              ACCOUNT,
              clearRevision ?? 0,
            ),
          ).toBe(true);
          expect(
            await owned(
              desktop.windows.bindLandingAccount(
                DESTINATION,
                ACCOUNT,
                admissionId,
              ),
            ),
          ).toBe(true);
        }
        if (order === "deferred transfer") {
          expect(desktop.windows.landingProjection(DESTINATION)).toMatchObject({
            pendingLandingDraftId: id,
            landingDrafts: [],
          });
          attempt.release();
          const resume = await owned(admission.promise);
          // Ownership changes synchronously. Close before the write can publish it.
          resume();
        } else if (order === "forward notice received") {
          expect(rowsOf(id)).toHaveLength(0);
        }
        const destinationSnapshot =
          desktop.disk.getWindowSnapshots()[DESTINATION];
        const forwardEpoch = destinationSnapshot.landingDrafts.find(
          (draft) => draft.id === id,
        )?.ownershipEpoch;
        expect(typeof forwardEpoch).toBe("string");

        const closeDestination = () => {
          if (mounted === null) {
            desktop.closeWindow(DESTINATION);
            return null;
          }
          const request = transport.requests.at(0);
          if (request === undefined) throw new Error("missing move request");
          act(() => mounted.editor.insertDictatedText(" late edit"));
          const content = mounted.runtime.store.getState().content;
          desktop.closeWindow(DESTINATION);
          // The forward notice writes the late edit into main before the close write finishes.
          act(() => desktop.deliver(SOURCE));
          expect(JSON.stringify(content)).toContain("late edit");
          expect(desktop.draftIds(SOURCE)).toContain(request.recoveryDraftId);
          return { id: request.recoveryDraftId, closed: true, content };
        };
        at("destination closes after ownership changes");
        const recovery = closeDestination();
        await owned(desktop.disk.flush());
        if (order === "deferred transfer") {
          expect(rowsOf(id)).toHaveLength(1);
          expect(rowsOf(id)[0]?.ownershipEpoch).not.toBe(forwardEpoch);
        } else attempt.release();
        await owned(attempt.replied);
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);

        at("invoke settles from final ownership");
        attempt.answer();
        await owned(moveEnd);
        expect(readStagedSandbox(surfaceKey)).toBe(staged);
        if (order === "unbound destination") {
          // Neither a forward notice nor a handback to an admitted owner reached the source.
          expect(toast.error).toHaveBeenCalledWith(HELD_TOAST);
          expect(
            useStagedSandboxStore.getState().begin(surfaceKey, false, 2, false),
          ).toBeNull();
        } else {
          expect(toast.error).not.toHaveBeenCalled();
          expect(rowsOf(id)).toMatchObject([
            {
              ownershipEpoch: forwardEpoch,
              content: INITIAL,
              closedOnThisDevice: true,
              returnedSandbox: destination,
            },
          ]);
          if (recovery !== null) {
            expect(
              useLandingDraftStore
                .getState()
                .drafts.filter((row) => row.id !== id),
            ).toMatchObject([recovery]);
          }
          expect(
            useStagedSandboxStore.getState().begin(surfaceKey, false, 2, false),
          ).toBe(clientRequestId);
        }
        at("done");
      } finally {
        await bound.close(true);
      }
    },
  );

  it.for([
    { name: "its admission is stale", failsBeforeLoad: false },
    { name: "its window fails before it loads", failsBeforeLoad: true },
  ])(
    "releases the stage when main refuses the move before any transfer because $name, and Send and the next move proceed",
    async ({ failsBeforeLoad }, { signal }) => {
      const at = guardPhases(signal);
      landingMocks.imagePartition = SOURCE;
      const bound = await openBoundLandingWindow(signal, {
        accountId: ACCOUNT,
        windowId: SOURCE,
        directory: null,
        bindSends: true,
      });
      const { desktop } = bound;
      const owned = ownedBy(bound, signal);
      try {
        at("stage");
        const { id } = await seedMarkedDraft(bound, owned);
        const surfaceKey = landingDraftOwnSurfaceKey(id);
        onTestFinished(() =>
          useStagedSandboxStore.getState().clear(surfaceKey),
        );
        useStagedSandboxStore.getState().stage(surfaceKey, STAGED_NEW_TARGET);
        const clientRequestId = useStagedSandboxStore
          .getState()
          .begin(surfaceKey, true, 1, false);
        if (clientRequestId === null)
          throw new Error("the stage has no create key");
        const staged = readStagedSandbox(surfaceKey);
        expect(staged).toMatchObject({
          target: STAGED_NEW_TARGET,
          clientRequestId,
        });
        const choiceBefore = rowsOf(id)[0]?.returnedSandbox;

        const transport = attachMoves(bound, [
          {
            window: DESTINATION,
            fails: false,
            holdAnswer: false,
            failsBeforeLoad,
          },
          {
            window: DESTINATION,
            fails: false,
            holdAnswer: false,
            failsBeforeLoad: false,
          },
        ]);
        const refused = transport.attempts.at(0);
        const moved = transport.attempts.at(1);
        if (refused === undefined || moved === undefined)
          throw new Error("missing planned move");
        // Otherwise the first request carries an admission main has already
        // moved past, as when main renews it before this window hears. Either
        // way main refuses it before any transfer.
        const bridge = windowsBridge(SOURCE, {
          request: (draftId, admissionId, marked) =>
            transport.request(
              draftId,
              !failsBeforeLoad &&
                transport.requests.length === 0 &&
                admissionId !== undefined
                ? admissionId + 1
                : admissionId,
              marked,
            ),
          finish: transport.finish,
        });
        const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
        bound.beforeClose(() => hook.unmount());
        const [refusedEnd, movedEnd] = watchMoveEnds();

        at("refused move");
        hook.result.current.requestOpenInNewWindow({ draftId: id });
        await owned(refused.replied);
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
        refused.release();
        await owned(refusedEnd);
        expect(transport.requests).toHaveLength(1);
        expect(
          desktop.windowRegistry
            .records()
            .some(({ windowId }) => windowId === DESTINATION),
        ).toBe(false);
        expect(toast.error).not.toHaveBeenCalled();
        expect(readStagedSandbox(surfaceKey)).toBe(staged);
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
        expect(rowsOf(id)).toHaveLength(1);
        expect(rowsOf(id)[0]?.returnedSandbox).toEqual(choiceBefore);

        at("send begins");
        expect(
          useStagedSandboxStore.getState().begin(surfaceKey, false, 2, false),
        ).toBe(clientRequestId);

        at("next move");
        desktop.hold(SOURCE);
        hook.result.current.requestOpenInNewWindow({ draftId: id });
        await owned(
          Promise.race([
            moved.accepted,
            movedEnd.then(() => {
              throw new Error("move ended before destination load");
            }),
          ]),
        );
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
        act(() => desktop.deliver(SOURCE));
        moved.release();
        await owned(movedEnd);

        at("moved");
        expect(transport.requests).toHaveLength(2);
        expect(toast.error).not.toHaveBeenCalled();
        expect(readStagedSandbox(surfaceKey)).toBeNull();
        expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
        at("done");
      } finally {
        await bound.close(true);
      }
    },
  );

  it("leaves the start running, with the typed text, when the move is refused", async ({
    signal,
  }) => {
    landingMocks.imagePartition = SOURCE;
    const bound = await openBoundLandingWindow(signal, {
      accountId: ACCOUNT,
      windowId: SOURCE,
      directory: null,
      bindSends: true,
    });
    try {
      const { id } = await seedMarkedDraft(bound, ownedBy(bound, signal));
      const surfaceKey = startWaits(id);
      const transport = attachMoves(bound, []);
      const bridge = windowsBridge(SOURCE, transport);
      const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
      bound.beforeClose(() => hook.unmount());
      // Another move holds the draft, so this one is refused.
      const held = beginMarkedDraftMove(id, SOURCE);
      if (held === null) throw new Error("expected the first move's hold");
      onTestFinished(held.end);

      act(() => hook.result.current.requestOpenInNewWindow({ draftId: id }));

      expect(toast.error).toHaveBeenCalledWith("Couldn't move this draft.");
      expect(readStartPageOpening(id)).toMatchObject({
        phase: { kind: "starting" },
        typed: TYPED_NEXT,
      });
      expect(readStagedSandbox(surfaceKey)).toMatchObject({ sendTaken: true });
      expect(rowsOf(id)[0]?.content).toEqual(INITIAL);
    } finally {
      await bound.close(true);
    }
  });

  it("moves nothing while the create is out, and the draft can be moved later", async ({
    signal,
  }) => {
    landingMocks.imagePartition = SOURCE;
    const bound = await openBoundLandingWindow(signal, {
      accountId: ACCOUNT,
      windowId: SOURCE,
      directory: null,
      bindSends: true,
    });
    try {
      const { id } = await seedMarkedDraft(bound, ownedBy(bound, signal));
      const surfaceKey = startWaits(id);
      markStartPageSending(id, {
        epicId: "epic-1",
        chatId: "chat-1",
        hostId: "sandbox-host",
        userId: ACCOUNT,
      });
      useStagedSandboxStore.getState().clear(surfaceKey);
      const transport = attachMoves(bound, []);
      const bridge = windowsBridge(SOURCE, transport);
      const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
      bound.beforeClose(() => hook.unmount());

      act(() => hook.result.current.requestOpenInNewWindow({ draftId: id }));

      expect(transport.requests).toHaveLength(0);
      expect(toast.error).not.toHaveBeenCalled();
      const later = beginMarkedDraftMove(id, SOURCE);
      expect(later).not.toBeNull();
      later?.end();
    } finally {
      await bound.close(true);
    }
  });

  it("releases the stage when staging throws before the request, and Send and the next move proceed", async ({
    signal,
  }) => {
    const at = guardPhases(signal);
    landingMocks.imagePartition = SOURCE;
    const bound = await openBoundLandingWindow(signal, {
      accountId: ACCOUNT,
      windowId: SOURCE,
      directory: null,
      bindSends: true,
    });
    const { desktop } = bound;
    const owned = ownedBy(bound, signal);
    onTestFinished(() => {
      staging.fail = null;
    });
    try {
      at("stage");
      const { id } = await seedMarkedDraft(bound, owned);
      const surfaceKey = landingDraftOwnSurfaceKey(id);
      onTestFinished(() => useStagedSandboxStore.getState().clear(surfaceKey));
      useStagedSandboxStore.getState().stage(surfaceKey, STAGED_NEW_TARGET);
      // Stays "creating": the release's owner-gone listener clears a "staged"
      // own stage whose draft has no open tab (`ownStageReleasable`).
      const clientRequestId = useStagedSandboxStore
        .getState()
        .begin(surfaceKey, true, 1, false);
      if (clientRequestId === null)
        throw new Error("the stage has no create key");
      const staged = readStagedSandbox(surfaceKey);
      expect(staged).toMatchObject({
        target: STAGED_NEW_TARGET,
        clientRequestId,
      });
      const choiceBefore = rowsOf(id)[0]?.returnedSandbox;
      const destination = storeReturnedSandbox({
        target: STAGED_NEW_TARGET,
        clientRequestId,
      });

      const transport = attachMoves(bound, [
        {
          window: DESTINATION,
          fails: false,
          holdAnswer: false,
          failsBeforeLoad: false,
        },
      ]);
      const attempt = transport.attempts.at(0);
      if (attempt === undefined) throw new Error("missing planned move");
      const bridge = windowsBridge(SOURCE, transport);
      const hook = renderHook(() => useDraftOpenInNewWindowFlow(bridge));
      bound.beforeClose(() => hook.unmount());
      const [failedEnd, movedEnd] = watchMoveEnds();

      at("staging throws");
      let heldWhileStaging: boolean | null = null;
      staging.fail = () => {
        heldWhileStaging = stagedSandboxMoveInFlight(surfaceKey);
        return Promise.reject(
          new Error("the image handoff could not be staged"),
        );
      };
      // The hook reports a throw after its settle has ended the move.
      const reported = Promise.withResolvers<void>();
      vi.mocked(toast.error).mockImplementationOnce(() => {
        reported.resolve();
        return "";
      });
      hook.result.current.requestOpenInNewWindow({ draftId: id });
      await owned(failedEnd);
      await owned(reported.promise);
      expect(heldWhileStaging).toBe(true);
      expect(transport.requests).toHaveLength(0);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(HELD_TOAST);
      expect(readStagedSandbox(surfaceKey)).toBe(staged);
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
      expect(rowsOf(id)[0]?.returnedSandbox).toEqual(choiceBefore);

      at("send begins");
      expect(
        useStagedSandboxStore.getState().begin(surfaceKey, false, 2, false),
      ).toBe(clientRequestId);

      at("next move");
      desktop.hold(SOURCE);
      hook.result.current.requestOpenInNewWindow({ draftId: id });
      await owned(
        Promise.race([
          attempt.accepted,
          movedEnd.then(() => {
            throw new Error("move ended before destination load");
          }),
        ]),
      );
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(true);
      act(() => desktop.deliver(SOURCE));
      attempt.release();
      await owned(movedEnd);

      at("moved");
      expect(transport.requests).toHaveLength(1);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(readStagedSandbox(surfaceKey)).toBeNull();
      expect(stagedSandboxMoveInFlight(surfaceKey)).toBe(false);
      await owned(desktop.disk.flush());
      expect(
        desktop.disk
          .durableWindowSnapshots()
          ?.[DESTINATION]?.landingDrafts.find((draft) => draft.id === id),
      ).toMatchObject({ returnedSandbox: returnedSandboxToJson(destination) });
      at("done");
    } finally {
      await bound.close(true);
    }
  });
});
