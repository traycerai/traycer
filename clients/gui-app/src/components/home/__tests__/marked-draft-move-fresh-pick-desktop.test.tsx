import {
  landingMocks,
  setupLandingComposerActions,
} from "./use-landing-composer-actions.fixture";
import {
  ACCOUNT,
  attachMoves,
  choose,
  DESTINATION,
  guardPhases,
  mountMarkedEditor,
  ownedBy,
  PICK,
  seedMarkedDraft,
  SOURCE,
  verifyPick,
  watchMoveEnds,
  windowsBridge,
} from "./marked-draft-move-desktop.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import { useDraftOpenInNewWindowFlow } from "@/components/layout/hooks/use-draft-open-in-new-window";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const HELD_TOAST = "Couldn't verify the draft move or save all edits.";
const LATE = "late edit";

/**
 * Fails the first run-settings file write that names `draftKey`, which is
 * main's write of the recovery copy's fresh pick. Every other write reaches
 * the disk, and the retry waits on the test main's manual clock.
 */
function failFreshPickWrite(draftKey: string): readonly string[] {
  const failed: string[] = [];
  const write = nodeDesktopStateFs.writeFile.bind(nodeDesktopStateFs);
  const spy = vi
    .spyOn(nodeDesktopStateFs, "writeFile")
    .mockImplementation((path, data) => {
      if (
        failed.length === 0 &&
        basename(path).startsWith("composer-run-settings.") &&
        data.includes(draftKey)
      ) {
        failed.push(path);
        return Promise.reject(new Error("the fresh pick could not be written"));
      }
      return write(path, data);
    });
  onTestFinished(() => spy.mockRestore());
  return failed;
}

describe("a marked draft move whose fresh pick cannot be saved", () => {
  setupLandingComposerActions();

  it("holds the move, keeps the late edit in one closed row and the pick under its old key", async ({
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
    try {
      at("project original");
      const { id, runKey } = await seedMarkedDraft(bound, owned);
      await owned(choose(bound, runKey, PICK));
      const { runtime, editor, releaseEditor } = await mountMarkedEditor(
        bound,
        signal,
        id,
      );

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
      const [ended] = watchMoveEnds();

      at("forward acceptance");
      desktop.hold(SOURCE);
      hook.result.current.requestOpenInNewWindow({ draftId: id });
      await owned(
        Promise.race([
          attempt.accepted,
          ended.then(() => {
            throw new Error("move ended before destination load");
          }),
        ]),
      );
      const recoveryDraftId = transport.requests.at(0)?.recoveryDraftId;
      if (recoveryDraftId === undefined)
        throw new Error("the request carried no recovery key");
      const failed = failFreshPickWrite(recoveryDraftId);

      at("late edit");
      act(() => editor.insertDictatedText(` ${LATE}`));
      expect(JSON.stringify(runtime.store.getState().content)).toContain(LATE);
      act(() => desktop.deliver(SOURCE));
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        { id: recoveryDraftId, closed: true },
      ]);

      at("finish");
      attempt.release();
      await owned(ended);

      at("held");
      expect(failed).toHaveLength(1);
      expect(transport.finishes).toMatchObject([
        {
          saved: false,
          completion: {
            draft: { id: recoveryDraftId, closed: true },
            runSelection: PICK,
          },
        },
      ]);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(HELD_TOAST);
      // On disk the original pick keeps its key and the recovery key has none.
      expect(bound.preferences.service.unsavedStores()).toContain(
        "traycer-gui-app:composer-run-settings",
      );
      const savedPicks = await owned(
        readFile(
          join(
            bound.preferences.directory,
            `composer-run-settings.${credentialAccountHash(ACCOUNT)}.json`,
          ),
          "utf8",
        ),
      );
      expect(savedPicks).toContain(runKey);
      expect(savedPicks).not.toContain(recoveryDraftId);

      await releaseEditor();
      await owned(flushLandingDraftProjection());
      await owned(desktop.disk.flush());
      const durable = desktop.disk.durableWindowSnapshots();
      if (durable === null) throw new Error("window file is not durable");
      const carrying = (rows: readonly object[]) =>
        rows.filter((row) => JSON.stringify(row).includes(LATE));
      const live = [SOURCE, DESTINATION].flatMap(
        (window) => desktop.windows.get(window).landingDrafts,
      );
      for (const rows of [
        live,
        Object.values(durable).flatMap((snapshot) => snapshot.landingDrafts),
      ]) {
        expect(carrying(rows)).toMatchObject([
          { id: recoveryDraftId, closed: true },
        ]);
      }

      // Only the first write failed, and its retry waits on the manual clock.
      // A flush writes the live record, which carried the pick for both keys.
      at("written");
      await owned(bound.preferences.service.flush());
      verifyPick(bound, runKey, PICK);
      verifyPick(bound, recoveryDraftId, PICK);
      at("done");
    } finally {
      await bound.close(true);
    }
  });
});
