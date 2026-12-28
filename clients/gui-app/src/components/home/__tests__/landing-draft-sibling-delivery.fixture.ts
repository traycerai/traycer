import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { useLandingDraftRetirements } from "@/lib/persist/landing-sends-port";
import { tabItemId } from "@/stores/tabs/layout";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import "fake-indexeddb/auto";
import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { TEST_HOST_ID } from "./use-landing-composer-actions.fixture";
import {
  ACCOUNT,
  SOURCE,
  DESTINATION,
  INITIAL,
  mountMarkedEditor,
} from "./marked-draft-move-desktop.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { act, fireEvent, screen } from "@testing-library/react";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { expect, vi } from "vitest";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingHostDelete,
  drainLandingSiblingSaves,
  dropRetiredLandingDrafts,
  flushLandingDraftProjection,
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function watchTabReplacement(id: string, focusOther: boolean) {
  tabCommandCoordinator.installSourceReconciliation();
  const draftTab = { kind: "draft" as const, id };
  const otherTab = {
    kind: "epic" as const,
    id: useEpicCanvasStore
      .getState()
      .openEpicTabInBackground("other-task", "another task"),
  };
  const active = focusOther ? otherTab : draftTab;
  useTabsStore.setState({
    items: [draftTab, otherTab].map((ref) => ({
      kind: "tab",
      id: tabItemId(ref),
      ref,
    })),
    activeItemId: tabItemId(active),
    stripOrder: [draftTab, otherTab],
  });
  expect(selectHostFocusedRef(useTabsStore.getState())).toEqual(active);
  return (successorId: string | undefined) => {
    const next = { kind: "draft", id: successorId };
    expect(useTabsStore.getState().items).toMatchObject([
      { ref: next },
      { ref: otherTab },
    ]);
    expect(selectHostFocusedRef(useTabsStore.getState())).toEqual(
      focusOther ? otherTab : next,
    );
  };
}

export async function checkSiblingDelivery(
  lane: string,
  { signal }: { signal: AbortSignal },
) {
  const open = (directory: string | null) =>
    openBoundLandingWindow(signal, {
      accountId: ACCOUNT,
      windowId: DESTINATION,
      directory,
      bindSends: true,
    });
  const bound = await open(null);
  const { desktop, preferences } = bound;
  const writer = desktop.openWindow(SOURCE);
  const admission = preferences.admissions.current();
  expect(
    preferences.admissions.bind(SOURCE, admission.admissionId, ACCOUNT, 0),
  ).toBe(true);
  expect(
    await desktop.windows.bindLandingAccount(
      SOURCE,
      ACCOUNT,
      admission.admissionId,
    ),
  ).toBe(true);
  const actions = useLandingDraftStore.getState();
  const id = actions.createDraft(null);
  actions.setDraftContent(id, INITIAL, null);
  await flushLandingDraftProjection();
  const original = desktop.windows.get(DESTINATION).landingDrafts.at(0);
  if (!original) throw new Error("missing original");
  const originalContent = original.content;
  // The sender receives the host copy, without the author's local marker.
  const {
    localContentEditId: _edit,
    localContentEdit: _dirty,
    ...source
  } = original;
  const writeAdmissionId = admission.writeAdmissionId ?? admission.admissionId;
  await desktop.windows.update(SOURCE, {
    landingAdmissionId: writeAdmissionId,
    landingDraftEdits: [{ kind: "create", draft: source, clearRevision: 0 }],
  });
  const submitted =
    lane === "older"
      ? {
          ...source,
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: "changed after the original was seen",
                  },
                ],
              },
            ],
          },
        }
      : source;
  if (submitted !== source)
    await desktop.windows.update(SOURCE, {
      landingAdmissionId: writeAdmissionId,
      landingDraftEdits: [
        {
          kind: "set",
          draftId: id,
          ownershipEpoch: null,
          clearRevision: 0,
          fields: { content: submitted.content },
        },
      ],
    });
  const { runtime, editor, releaseEditor } = await mountMarkedEditor(
    bound,
    signal,
    id,
  );
  const expectReplacement = watchTabReplacement(id, lane === "saved");
  const dom = screen.getByTestId("composer-editor");
  const composing = lane === "composing" || lane === "host delete";
  const savedBeforeSend = ["saved", "sent copy"].includes(lane);
  async function editBeforeDelivery() {
    if (composing) fireEvent.compositionStart(dom);
    if (savedBeforeSend || lane === "editor only" || lane === "duplicate")
      act(() => editor.insertPlainText(" unsent"));
    if (savedBeforeSend) {
      runtime.flush();
      await flushLandingDraftProjection();
      expect(
        desktop.windows.get(DESTINATION).landingDrafts.at(0)?.content,
      ).toEqual(runtime.store.getState().content);
    } else
      expect(useLandingDraftStore.getState().drafts.at(0)?.content).toEqual(
        INITIAL,
      );
  }
  await editBeforeDelivery();
  const call = bound.sends.call.bind(bound.sends);
  const releaseWork = savedBeforeSend ? runtime.beginWork() : undefined;
  let unavailable = ["unavailable", "saved", "sent copy"].includes(lane);
  let answered = false;
  const lookup = vi.spyOn(bound.sends, "call").mockImplementation((request) => {
    if (request.kind === "landing-sibling" && request.draftId === id) {
      if (unavailable) throw new Error("lost reply");
      answered = true;
    }
    return call(request);
  });
  const gate = Promise.withResolvers<void>();
  const delayed = ["late ack", "divergence"].includes(lane);
  const saved = Promise.withResolvers<void>();
  const deliveries = [{ draftId: id }];
  let separate: string | undefined;
  const independentRows = () =>
    separate ? [{ id: separate, content: INITIAL }] : [];
  const update = desktop.windows.update.bind(desktop.windows);
  let first = true;
  const writes = vi
    .spyOn(desktop.windows, "update")
    .mockImplementation(async (window, patch) => {
      const lose =
        first &&
        patch.landingDraftEdits?.some(
          (edit) => edit.kind === "set" && edit.siblingSequence !== undefined,
        );
      if (lose) first = false;
      if (lose && lane === "lost write") throw new Error("not received");
      const result = await update(window, patch);
      if (lose && lane === "lost answer") throw new Error("reply lost");
      if (
        delayed &&
        patch.landingDraftEdits?.some(
          (edit) =>
            edit.kind === "set" &&
            edit.draftId === id &&
            edit.siblingSequence !== undefined,
        )
      ) {
        saved.resolve();
        await gate.promise;
      }
      return result;
    });
  bound.beforeClose(() => {
    gate.resolve();
    writes.mockRestore();
    lookup.mockRestore();
  });
  function send() {
    desktop.hold(DESTINATION);
    expect(
      writer.landingSends.call({
        kind: "retire-draft",
        draftId: id,
        clearRevision: 0,
        deleteTarget: { hostId: TEST_HOST_ID, accountId: ACCOUNT },
        hostDeleted: false,
        hostDelivered: true,
        confirmedAccountId: ACCOUNT,
        confirmedSource: {
          submittedFingerprint: landingSiblingFingerprint(submitted),
          kind: "row",
          clearRevision: 0,
          ownershipEpoch: null,
          writeAdmissionId,
        },
      }).kind,
    ).toBe("draft-retired");
  }
  async function deliverNotice() {
    if (lane === "unavailable" || delayed || lane.startsWith("lost "))
      act(() => editor.insertPlainText(" unsent"));
    if (lane === "delayed paste") act(() => editor.insertPlainText(" pasted"));
    if (lane === "duplicate")
      act(() => dropRetiredLandingDrafts(new Set([id])));
    const image = lane === "image" || lane === "host image";
    const metadata = {
      fileName: "a.png",
      mimeType: "image/png",
      size: 4,
      byHashEligible: true,
    };
    if (image)
      act(() =>
        editor.insertImageAttachments(
          [{ id: "img", ...metadata, b64content: "AAAA" }],
          "caret",
        ),
      );
    if (lane === "host image") act(() => applyLandingHostDelete(id));
    act(() => desktop.deliver(DESTINATION));
    if (image) {
      runtime.flush();
      await flushLandingDraftProjection();
      expect(draftRuntimeRegistry.isCurrentRuntime(runtime)).toBe(true);
      expect(
        useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft),
      ).toMatchObject([{ id }]);
      act(() => {
        expect(
          editor.rewriteImageAttachmentHashById("img", {
            ...metadata,
            hash: "ab".repeat(32),
          }),
        ).toBe(true);
      });
      expect(JSON.stringify(runtime.store.getState().content)).toContain(
        "ab".repeat(32),
      );
    }
  }
  function expectHidden(copyId: string) {
    const inventory = listDraftInventory({
      scope: { surface: "landing", activeDraftId: id },
      filter: "current",
      landing: useLandingDraftStore.getState().drafts,
      landingRetirementView: useLandingDraftRetirements.getState(),
      composer: {},
      newChat: {},
      openChatDraftKeys: new Set(),
      liveSessionHostIds: new Set(),
    });
    expect(inventory.some((item) => item.id === copyId)).toBe(false);
    act(() => actions.openDraft(copyId));
    expect(useLandingDraftStore.getState().activeDraftId).toBe(id);
  }
  async function finishEdit() {
    if (releaseWork) {
      try {
        // The handed copy is published by the completed window write.
        await desktop.disk.flush();
        expect(
          useLandingDraftStore.getState().drafts.some((d) => d.id !== id),
        ).toBe(true);
        const copy = desktop.windows.get(DESTINATION).landingDrafts.at(0);
        if (!copy || copy.id === id) throw new Error("missing kept copy");
        if (lane === "saved") {
          expectHidden(copy.id);
          unavailable = false;
          await vi.advanceTimersByTimeAsync(300);
          expect(answered).toBe(true);
          expectHidden(copy.id);
        } else {
          expect(
            call({
              kind: "retire-draft",
              draftId: copy.id,
              clearRevision: 0,
              deleteTarget: { hostId: TEST_HOST_ID, accountId: ACCOUNT },
              hostDeleted: false,
              hostDelivered: true,
              confirmedAccountId: ACCOUNT,
              confirmedSource: {
                submittedFingerprint: landingSiblingFingerprint(copy),
                kind: "row",
                clearRevision: 0,
                ownershipEpoch: null,
                writeAdmissionId,
              },
            }).kind,
          ).toBe("draft-retired");
          deliveries.push({ draftId: copy.id });
          act(() => dropRetiredLandingDrafts(new Set([id, copy.id])));
          unavailable = false;
        }
      } finally {
        releaseWork();
      }
    }
    if (lane === "unavailable") {
      expect(
        useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft),
      ).toMatchObject([{ id }]);
      unavailable = false;
    }
    if (delayed) {
      const drain = drainLandingSiblingSaves();
      try {
        await untilAborted(saved.promise, signal);
        const copy = desktop.windows.get(DESTINATION).landingDrafts.at(0);
        if (!copy || copy.id === id) throw new Error("missing committed copy");
        if (lane === "late ack") {
          expectHidden(copy.id);
        } else {
          separate = copy.id;
          const directWrite = update(DESTINATION, {
            landingAdmissionId: writeAdmissionId,
            landingDraftEdits: [
              {
                kind: "set",
                draftId: copy.id,
                clearRevision: 0,
                ownershipEpoch: null,
                fields: {
                  content: originalContent,
                  localContentEditId: "another-edit",
                },
              },
            ],
          });
          // Direct writes bypass the projection fixture's fake-clock flush.
          await desktop.disk.flush();
          await directWrite;
        }
        act(() => applyLandingHostDelete(id));
        expect(draftRuntimeRegistry.isCurrentRuntime(runtime)).toBe(true);
        act(() => editor.insertPlainText(" after save"));
      } finally {
        gate.resolve();
      }
      vi.setTimerTickMode("nextTimerAsync");
      await untilAborted(drain, signal);
      if (separate)
        expect(desktop.windows.get(DESTINATION).landingDrafts).toHaveLength(2);
      expect(desktop.windows.get(DESTINATION).landingDrafts).toMatchObject([
        ...independentRows(),
        { content: runtime.store.getState().content },
      ]);
    }
    if (composing) {
      if (lane === "host delete") act(() => applyLandingHostDelete(id));
      expect(draftRuntimeRegistry.isCurrentRuntime(runtime)).toBe(true);
      expect(
        useLandingDraftStore.getState().drafts.filter(isOpenLandingDraft),
      ).toMatchObject([{ id }]);
      fireEvent.compositionEnd(dom);
      act(() => editor.insertPlainText(" 完"));
    }
  }
  async function deliverAndObserveRemoval() {
    // Subscribe before delivery so an immediate removal is observed too.
    const removed = Promise.withResolvers<void>();
    const stop = useLandingDraftStore.subscribe(({ drafts }) => {
      if (!drafts.some((draft) => draft.id === id)) removed.resolve();
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      send();
      await deliverNotice();
      if (lane === "duplicate")
        act(() => dropRetiredLandingDrafts(new Set([id])));
      await finishEdit();
      const snapshot = runtime.store.getState();
      // Permit composition end and lost-IPC retries to run on the fake clock.
      if (!delayed) vi.setTimerTickMode("nextTimerAsync");
      await untilAborted(removed.promise, signal);
      return snapshot;
    } finally {
      stop();
      vi.useRealTimers();
    }
  }
  const snapshot = await deliverAndObserveRemoval();
  const kept = !["same", "older", "sent copy"].includes(lane);
  if (kept) expect(snapshot.content).not.toEqual(INITIAL);
  expect(useLandingDraftStore.getState().drafts.some((d) => d.id === id)).toBe(
    false,
  );
  const rows = useLandingDraftStore
    .getState()
    .drafts.filter((d) => d.id !== separate);
  expect(rows).toHaveLength(kept ? 1 : 0);
  const successor = rows.at(0);
  if (kept) {
    expect(successor).toMatchObject({
      runSettingsKey: id,
      content: snapshot.content,
      selection: snapshot.selection,
    });
    expectReplacement(successor?.id);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(successor?.id);
  }
  if (lane.startsWith("lost ")) expect(first).toBe(false);
  await releaseEditor();
  await flushLandingDraftProjection();
  await desktop.disk.flush();
  expect(desktop.store.view()?.deliveries).toMatchObject(deliveries);
  await bound.close(true);
  draftRuntimeRegistry.resetForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  const cold = await open(desktop.directory);
  expect(cold.desktop.windows.get(DESTINATION).landingDrafts).toMatchObject(
    successor
      ? [
          ...independentRows(),
          {
            id: successor.id,
            runSettingsKey: id,
            content: snapshot.content,
            selection: snapshot.selection,
          },
        ]
      : [],
  );
}
