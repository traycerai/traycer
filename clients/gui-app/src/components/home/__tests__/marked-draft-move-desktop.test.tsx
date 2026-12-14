import {
  landingMocks,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import {
  attachMoves,
  choose,
  DESTINATION,
  guardPhases,
  INITIAL,
  MARKED_INTRO,
  mountMarkedEditor,
  ownedBy,
  PICK,
  seedMarkedDraft,
  SOURCE,
  ACCOUNT,
  verifyPick,
} from "./marked-draft-move-desktop.fixture";
import {
  openBoundLandingWindow,
  type BoundLandingWindow,
} from "./bound-landing-window.fixture";
import { act } from "@testing-library/react";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { describe, expect, it, vi } from "vitest";
import {
  beginMarkedDraftMove,
  requestMarkedDraftMove,
} from "@/lib/windows/marked-draft-move";
import {
  selectLandingDraftRunSelection,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

describe("late text during a marked desktop draft transfer", () => {
  setupLandingComposerActions();

  it.for([
    { name: "move", rollback: false },
    { name: "post-publication rollback", rollback: true },
  ])(
    "retains one independent closed edit through $name and restart",
    async ({ rollback }, { signal }) => {
      const at = guardPhases(signal);
      landingMocks.imagePartition = SOURCE;
      const open = (directory: string | null) =>
        openBoundLandingWindow(signal, {
          accountId: ACCOUNT,
          windowId: SOURCE,
          directory,
          bindSends: true,
        });
      const bound = await open(null);
      const { desktop } = bound;
      const owned = ownedBy(bound, signal);
      const initial = INITIAL;
      const intro = MARKED_INTRO;
      try {
        at("project original");
        const { id, runKey } = await seedMarkedDraft(bound, owned);
        await owned(choose(bound, runKey, PICK));

        at("mount editor");
        const { runtime, editor, incarnation, releaseEditor } =
          await mountMarkedEditor(bound, signal, id);
        const transport = attachMoves(bound, [
          {
            window: DESTINATION,
            fails: rollback,
            holdAnswer: false,
            failsBeforeLoad: false,
          },
        ]);
        const attempt = transport.attempts.at(0);
        if (attempt === undefined) throw new Error("missing planned move");
        const scope = beginMarkedDraftMove(id, SOURCE);
        if (scope === null) throw new Error("marked move not admitted");
        const { recoveryDraftId } = scope.request;
        const stop = () => attempt.release();
        signal.addEventListener("abort", stop, { once: true });
        let move: Promise<string> | null = null;
        let late = runtime.store.getState();
        let movedEpoch: string | undefined;
        try {
          at("forward acceptance");
          expect(scope.runtime).toBe(runtime);
          expect(recoveryDraftId).not.toBe(id);
          if (runKey !== id) expect(recoveryDraftId).not.toBe(runKey);
          runtime.flush();
          await owned(flushLandingDraftProjection());
          await owned(desktop.disk.flush());
          desktop.hold(SOURCE);
          move = requestMarkedDraftMove(
            scope,
            transport.request,
            transport.finish,
            null,
          );
          bound.track(move.then(() => undefined));
          await untilAborted(
            Promise.race([
              attempt.accepted,
              move.then(() => {
                throw new Error("move ended before destination load");
              }),
            ]),
            signal,
          );
          const transferred =
            desktop.disk.durableWindowSnapshots()?.[DESTINATION]?.landingDrafts;
          expect(transferred).toMatchObject([
            { id, deviceOnly: { content: initial, intro } },
          ]);
          movedEpoch = transferred?.[0]?.ownershipEpoch;
          expect(typeof movedEpoch).toBe("string");
          expect(desktop.draftIds(SOURCE)).not.toContain(id);

          at("original editor before notice");
          const revision = runtime.store.getState().contentRevision;
          act(() => editor.insertDictatedText(" late edit"));
          late = runtime.store.getState();
          expect(late.contentRevision).toBeGreaterThan(revision);
          expect(JSON.stringify(late.content)).toContain("late edit");
          expect(late.selection).not.toBeNull();
          expect(editor.getEditorIncarnation()).toBe(incarnation);
          expect(
            useLandingDraftStore
              .getState()
              .drafts.find((draft) => draft.id === id)?.content,
          ).toEqual(initial);
          at("forward notice");
          act(() => desktop.deliver(SOURCE));
          expect(runtime.sourceWasTransferred()).toBe(true);
          expect(useLandingDraftStore.getState().drafts).toMatchObject([
            {
              id: recoveryDraftId,
              closed: true,
              content: late.content,
              selection: late.selection,
              intro,
            },
          ]);
          at("finish");
          attempt.release();
          expect(await untilAborted(move, signal)).toBe(
            rollback ? "rolled-back" : "moved",
          );
          expect(transport.finishes).toMatchObject([
            {
              saved: true,
              completion: {
                draft: { id: recoveryDraftId, closed: true },
                runSelection: PICK,
              },
            },
          ]);
        } finally {
          signal.removeEventListener("abort", stop);
          attempt.release();
          try {
            if (move !== null) await untilAborted(move, signal);
          } finally {
            scope.end();
          }
        }

        at("detach");
        await releaseEditor();
        await owned(flushLandingDraftProjection());
        await owned(desktop.disk.flush());
        const checkSaved = (window: BoundLandingWindow) => {
          const saved = window.desktop.disk.durableWindowSnapshots();
          if (saved === null) throw new Error("window file is not durable");
          const all = Object.values(saved).flatMap(
            (snapshot) => snapshot.landingDrafts,
          );
          expect(all).toHaveLength(2);
          expect(
            saved[SOURCE]?.landingDrafts.find(
              (draft) => draft.id === recoveryDraftId,
            ),
          ).toMatchObject({
            closed: true,
            content: null,
            selection: late.selection,
            deviceOnly: { content: late.content, intro },
          });
          const live = window.desktop.windows.get(SOURCE).landingDrafts;
          expect(
            live.find((draft) => draft.id === recoveryDraftId),
          ).toStrictEqual(
            saved[SOURCE]?.landingDrafts.find(
              (draft) => draft.id === recoveryDraftId,
            ),
          );
          const owner = rollback ? SOURCE : DESTINATION;
          const transferred = saved[owner]?.landingDrafts.find(
            (draft) => draft.id === id,
          );
          expect(transferred).toMatchObject({
            closed: false,
            deviceOnly: { content: initial, intro },
          });
          expect(typeof transferred?.ownershipEpoch).toBe("string");
          if (rollback)
            expect(transferred?.ownershipEpoch).not.toBe(movedEpoch);
          else expect(transferred?.ownershipEpoch).toBe(movedEpoch);
          verifyPick(window, runKey, PICK);
          verifyPick(window, recoveryDraftId, PICK);
        };
        checkSaved(bound);
        at("quit");
        await bound.close(true);
        signal.throwIfAborted();
        draftRuntimeRegistry.resetForTesting();
        useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
        at("cold reopen");
        const cold = await open(desktop.directory);
        let finished = false;
        try {
          checkSaved(cold);
          const restored = useLandingDraftStore.getState().drafts;
          expect(
            restored.find((draft) => draft.id === recoveryDraftId),
          ).toMatchObject({
            closed: true,
            content: late.content,
            selection: late.selection,
            intro,
          });
          expect(restored.some((draft) => draft.id === id)).toBe(rollback);
          expect(
            selectLandingDraftRunSelection(
              useComposerRunSettingsStore.getState(),
              recoveryDraftId,
            ),
          ).toStrictEqual(PICK);
          const changed = {
            settings: { ...PICK.settings, model: "independent" },
            followsDefault: false,
          };
          const write = choose(cold, recoveryDraftId, changed);
          cold.track(write);
          await untilAborted(write, signal);
          verifyPick(cold, runKey, PICK);
          expect(
            selectLandingDraftRunSelection(
              useComposerRunSettingsStore.getState(),
              runKey,
            ),
          ).toStrictEqual(PICK);
          finished = true;
        } finally {
          await cold.close(!finished || signal.aborted);
        }
        at("done");
      } finally {
        await bound.close(true);
      }
    },
  );
});
