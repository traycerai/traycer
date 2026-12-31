import { it, expect, vi } from "vitest";
import {
  RunnerHostInvoke,
  RunnerHostEvent,
} from "../../../ipc-contracts/ipc-channels";
import type { UnsyncedEditsSnapshotEntry } from "../../../ipc-contracts/app-lifecycle-types";
import {
  invoke,
  BOOT_CASE_BUDGET_MS,
  bootTwoWindows,
  quitOutcome,
  bootShell as shell,
  useBootHarness,
} from "./boot-harness";

import { mountCanvasQuitEditor } from "@/components/canvas-artifact/__tests__/canvas-quit-editor-support";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  FreshUnsyncedSnapshotRequest,
  FreshUnsyncedSnapshotResponse,
} from "../../../ipc-contracts/app-lifecycle-types";

useBootHarness();

it(
  "protects a sibling canvas edit during the host quit decision",
  async () => {
    // The second window is MRU and therefore A, the host prompt recipient.
    const windows = await bootTwoWindows([], []);
    const a = windows.b;
    const b = windows.a;
    b.wedged = true; // Disable only FakeRenderer. The live bridge answers below.
    const epicId = "epic-1";
    const registry = getOpenEpicRegistry();
    const handle = openStoreForTest({
      epicId,
      userId: "editor-one",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    registry.acquireMounted(epicId, () => handle);
    await handle.flush();
    const reviews: FreshUnsyncedSnapshotResponse[] = [];
    const drains: FreshUnsyncedSnapshotResponse[] = [];
    const outstanding = new Map<string, boolean>();
    const bridge: {
      fresh: ((req: FreshUnsyncedSnapshotRequest) => void) | null;
      question: ((request: unknown) => void) | null;
    } = { fresh: null, question: null };
    const answers: unknown[] = [];
    const replies: Promise<unknown>[] = [];
    vi.stubGlobal("runnerHost", {
      appLifecycle: {
        setUnsyncedEditsSnapshot: (
          rows: readonly UnsyncedEditsSnapshotEntry[],
        ) => b.push(rows),
        onQuitRequested: (callback: (request: unknown) => void) => {
          bridge.question = callback;
          return {
            dispose: () => {
              bridge.question = null;
            },
          };
        },
        acknowledgeQuitRequest: (id: string) =>
          invoke(RunnerHostInvoke.acknowledgeQuitRequest, b.window, id),
        respondToQuitRequest: (answer: unknown) => {
          answers.push(answer);
          return invoke(
            RunnerHostInvoke.respondToQuitRequest,
            b.window,
            answer,
          );
        },
        onGetFreshUnsyncedSnapshot: (
          callback: (req: FreshUnsyncedSnapshotRequest) => void,
        ) => {
          bridge.fresh = callback;
          return {
            dispose: () => {
              bridge.fresh = null;
            },
          };
        },
        respondFreshUnsyncedSnapshot: (
          reply: FreshUnsyncedSnapshotResponse,
        ) => {
          const review = outstanding.get(reply.requestId);
          if (review === undefined) throw new Error("Unmatched exit reply");
          outstanding.delete(reply.requestId);
          (review ? reviews : drains).push(reply);
          const result = invoke(
            RunnerHostInvoke.freshUnsyncedSnapshotResponse,
            b.window,
            reply,
          );
          replies.push(result);
          return result;
        },
      },
    });
    b.window.onSend(({ channel, payload }) => {
      if (channel === RunnerHostEvent.quitRequested) bridge.question?.(payload);
      if (
        channel !== RunnerHostEvent.getFreshUnsyncedSnapshot ||
        !payload ||
        typeof payload !== "object"
      )
        return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string" || !bridge.fresh)
        throw new Error("No B responder");
      const reviewOnly = Reflect.get(payload, "reviewOnly") === true;
      outstanding.set(requestId, reviewOnly);
      bridge.fresh({ requestId, reviewOnly });
    });
    const asks: string[] = [];
    let prompt: PromiseWithResolvers<string>;
    a.window.onSend(({ channel, payload }) => {
      if (
        channel !== RunnerHostEvent.hostQuitRequest ||
        !payload ||
        typeof payload !== "object"
      )
        return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string") throw new Error("No host request id");
      asks.push(requestId);
      replies.push(
        invoke(RunnerHostInvoke.hostQuitAcknowledge, a.window, requestId),
      );
      prompt.resolve(requestId);
    });
    const canvas = mountCanvasQuitEditor(epicId);
    const draft = "Canvas words typed in B during Ask";
    try {
      expect(registry.getUnsyncedEdits()).toHaveLength(0);
      await invoke(RunnerHostInvoke.hostQuitListening, a.window, true);
      shell.quitMode = "ask";
      shell.hostRunning = true;
      shell.dialogDeferred = true;
      prompt = Promise.withResolvers<string>();
      shell.quit();
      const firstRequestId = await prompt.promise;
      expect(asks).toHaveLength(1);
      expect(shell.pendingDialogs).toHaveLength(0);
      expect(shell.quitCompleted).toBe(0);
      expect(
        a.freshReads.some((r) => r.reviewOnly && r.epicIds.length === 0),
      ).toBe(true);
      expect(reviews).toMatchObject([{ snapshot: [] }]);
      expect(canvas.readOnly()).toBe(false);
      canvas.editAndDrop(draft);
      expect(canvas.visibleNote(draft)).toBeTruthy();
      expect(canvas.text()).toBe(draft);
      expect(canvas.sent).toHaveLength(0);
      expect(b.holdsWords()).toBe(true);
      const keepHost = (requestId: string) =>
        invoke(RunnerHostInvoke.hostQuitRespond, a.window, {
          requestId,
          decision: { kind: "keep", remember: false },
        });
      await keepHost(firstRequestId);
      expect(await quitOutcome()).toBe("app stayed open");
      await Promise.all(replies);
      expect(drains).toMatchObject([
        {
          snapshot: [{ epicId, isDirty: true, unsyncable: true, queueSize: 0 }],
        },
      ]);
      expect(outstanding.size).toBe(0);
      expect(shell.quitCompleted).toBe(0);
      expect(a.quitQuestions).toHaveLength(0);
      expect(b.window.messagesOn(RunnerHostEvent.quitRequested)).toHaveLength(
        0,
      );
      expect(answers).toHaveLength(0);
      expect(shell.dialogCalls).toHaveLength(0);
      expect(b.window.isDestroyed()).toBe(false);
      expect(canvas.visibleNote(draft)).toBeTruthy();
      expect(canvas.text()).toBe(draft);
      expect(canvas.closed).toBe(false);
      expect(canvas.sent).toHaveLength(0);

      // The editor can still finish its write.
      canvas.reconnect();
      expect(canvas.sent).toMatchObject([
        { kind: "updateNote", noteId: "n1", patch: { text: draft } },
      ]);
      canvas.answer(draft);
      expect(canvas.text()).toBe(draft);
      expect(registry.getUnsyncedEdits()).toHaveLength(0);

      // A new quit, this time with explicit discard. A's row only becomes
      // unsyncable after consent, which covers it.
      const peer = {
        epicId,
        title: "Same task",
        isDirty: true,
        queueSize: 0,
        unsyncable: false,
      };
      await a.push([peer]);
      a.answer = "userConfirmedDiscard";
      shell.quitStayedOpen = 0;
      prompt = Promise.withResolvers<string>();
      shell.quit();
      const secondRequestId = await prompt.promise;
      expect(asks).toEqual([firstRequestId, secondRequestId]);
      expect(secondRequestId).not.toBe(firstRequestId);
      expect(a.answers).toEqual(["userConfirmedDiscard"]);
      await a.push([{ ...peer, unsyncable: true }]);
      await keepHost(secondRequestId);
      expect(await quitOutcome()).toBe("app quit");
      expect(a.quitQuestions).toHaveLength(1);
      expect(shell.quitCompleted).toBe(1);
      expect(shell.dialogCalls).toHaveLength(0);
      expect(reviews).toHaveLength(2);
      expect(drains).toHaveLength(2);
      expect(canvas.sent).toHaveLength(1);
    } finally {
      canvas.dispose();
      registry.disposeAll();
      vi.unstubAllGlobals();
    }
  },
  BOOT_CASE_BUDGET_MS,
);
