import "../../../../__tests__/test-browser-apis";
import {
  editorHandleForPrompt,
  landingMocks,
  queryClientWrapper,
} from "./use-landing-composer-actions.fixture";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { render, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { expect, it, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import * as landingStore from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
} from "@/lib/drafts/draft-mirror-coordinator";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { tabItemId } from "@/stores/tabs/layout";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import {
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { startHeldLandingSends } from "@/lib/epics/held-landing-sends";
import { setLandingPlacementHostReader } from "@/lib/drafts/draft-local-edits";
import { registerPersonalDraftComputers } from "@/lib/drafts/__tests__/draft-computers";
import {
  setupLandingAccountWindow,
  testSignal,
  PROMPT,
  mountLanding,
  sendBoundDraft,
  installAccountLandingSendsMain,
  openAccountWindow,
  landingHostDocument,
  installSavedVersion,
} from "./landing-account-window.fixture";

export function checkReturnedLandingDraft(minor: 0 | 1): void {
  setupLandingAccountWindow();

  async function openOtherDevice(
    document: Extract<DraftDocument, { kind: "landing" }>,
  ) {
    vi.resetModules();
    const other = await import("@/stores/home/landing-draft-store");
    const { useTabsStore: tabs } = await import("@/stores/tabs/store");
    const commands = await import("@/stores/tabs/tab-command-coordinator");
    commands.tabCommandCoordinator.installSourceReconciliation();
    const id = document.draftId;
    expect(
      other.applyLandingHostDocument(document, document.portable.content),
    ).toBe(true);
    other.useLandingDraftStore.getState().openDraft(id);
    const ref = { kind: "draft" as const, id };
    tabs.setState({
      items: [{ kind: "tab", id: tabItemId(ref), ref }],
      activeItemId: tabItemId(ref),
      stripOrder: [ref],
    });
    const check = () => {
      expect(selectHostFocusedRef(tabs.getState())).toEqual(ref);
      expect(
        other.useLandingDraftStore.getState().drafts.find((d) => d.id === id)
          ?.content,
      ).toEqual(document.portable.content);
    };
    check();
    return check;
  }
  async function mountSendingEditor(
    host: AccountHost,
    draftId: string,
    initial: JsonContent,
  ) {
    const runtime = draftRuntimeRegistry.getOrHydrate(draftId);
    if (!runtime) throw new Error("missing draft runtime");
    tabCommandCoordinator.installSourceReconciliation();
    useLandingDraftStore.getState().openDraft(draftId);
    const ref = { kind: "draft" as const, id: draftId };
    useTabsStore.setState({
      items: [{ kind: "tab", id: tabItemId(ref), ref }],
      activeItemId: tabItemId(ref),
      stripOrder: [ref],
    });
    const ready = Promise.withResolvers<void>();
    const editor = createRef<ComposerPromptEditorHandle>();
    render(
      <ComposerPromptEditor
        ref={editor}
        initialContent={initial}
        initialSelection={null}
        pickerStore={createComposerPickerStore()}
        placeholder="test"
        editorClassName={undefined}
        stabilizeImageAttachmentCaret={false}
        isActive
        disabled={false}
        slashProviderId={null}
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        onDocumentChange={(content, selection) =>
          runtime.setSnapshot(content, selection)
        }
        onSelectionChange={(selection, changed) => {
          if (!changed) runtime.setSelection(selection);
        }}
        onSubmit={() => undefined}
        onPaste={() => undefined}
        onDragOver={() => undefined}
        onDrop={() => undefined}
        onKeyDown={undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
        onEditorReady={() => ready.resolve()}
      />,
      { wrapper: queryClientWrapper(host.queryClient) },
    );
    await untilAborted(ready.promise, testSignal);
    const handle = editor.current;
    if (!handle) throw new Error("missing mounted editor");
    return handle;
  }

  it.each([
    { minor, success: true, arrival: "during", caret: false },
    ...["during", "after", "restart"].flatMap((arrival) =>
      [true, false].map((caret) => ({
        minor,
        success: false,
        arrival,
        caret,
      })),
    ),
  ])(
    "keeps the submitting tab with delete 1.$minor (created=$success, arrival=$arrival, caret=$caret)",
    async ({ minor, success, arrival, caret }) => {
      const draftId = "held-during-create";
      const storeId = "7b1e74b5-7538-4ad8-b3af-c8905608523c";
      const started = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      const initial = editorHandleForPrompt(PROMPT).getJSON();
      const phone = editorHandleForPrompt("newer on phone").getJSON();
      let rows: DraftDocument[] = [];
      const creates: unknown[] = [];
      const bases: (number | undefined)[] = [];
      const host = createAccountHost({
        "epic.create": async (request) => {
          creates.push(request.chat?.initialMessage?.content);
          started.resolve();
          await answer.promise;
          if (!success && creates.length === 1)
            throw new HostRpcError({
              code: "FORBIDDEN",
              message: "create refused",
              method: "epic.create",
              requestId: "refused",
              fatalDetails: null,
            });
          return { roomInfo: null, task: null };
        },
        "drafts.list": () => ({
          scopeId: null,
          storeId,
          drafts: rows,
          tombstones: [],
          snapshotSeq: 0,
        }),
        "drafts.deleteChecked": ({ operationId }) => ({
          operationId,
          status: "conflict",
        }),
      });
      host.signIn("user-a");
      registerPersonalDraftComputers("user-a", [host.hostId]);
      let bound = await installAccountLandingSendsMain(true);
      setLandingPlacementHostReader(() => host.hostId);
      const original = await installSavedVersion({
        draftId,
        hostId: host.hostId,
        storeId,
        content: initial,
        state: "clean",
        pending: false,
        cloudRoute: false,
      });
      rows = [original];
      const { sendDraft } = mountLanding(host);
      recordNegotiatedHostManifest(host.hostId, {
        "epic.create": { major: 1, minor: 2 },
        "drafts.list": { major: 2, minor: 2 },
        "drafts.upsert": { major: 2, minor: 1 },
        "drafts.deleteChecked": { major: 1, minor },
        "drafts.delete": { major: 1, minor: 0 },
      });
      const ready = Promise.withResolvers<void>();
      const stream = drivenDraftStreamClient(() => ready.resolve());
      let session = acquireDraftMirrorSession({
        hostId: host.hostId,
        client: host.client,
        streamClient: stream.client,
        timing: undefined,
      });
      bound.beforeClose(() => releaseDraftMirrorSession(host.hostId));
      await untilAborted(ready.promise, testSignal);
      const editor = await mountSendingEditor(host, draftId, initial);
      const active = () => selectHostFocusedRef(useTabsStore.getState());
      expect(active()).toEqual({ kind: "draft", id: draftId });
      const newer = landingHostDocument({
        draftId,
        ownerHostId: host.hostId,
        origin: "own",
        revision: 5,
        content: phone,
      });
      rows = [newer];
      host.messenger.setHandlerAtVersion(
        "drafts.upsert",
        { major: 2, minor: 1 },
        ({ draft, expectedRevision }) => {
          if (draft.draftId === draftId) {
            bases.push(expectedRevision);
            return { outcome: "conflict" as const, draft: newer };
          }
          if (draft.kind !== "landing")
            throw new Error("expected a landing draft");
          const saved = { ...original, ...draft, revision: 1 };
          rows.push(saved);
          return { draft: saved };
        },
      );
      const checkOther =
        success && minor === 1 ? await openOtherDevice(newer) : null;
      const complete = sendBoundDraft(bound, draftId, () =>
        sendDraft(editor, draftId),
      );
      const content = () =>
        useLandingDraftStore.getState().drafts.find((d) => d.id === draftId)
          ?.content;
      try {
        await untilAborted(started.promise, testSignal);
        if (arrival === "during") {
          const applied = vi.spyOn(landingStore, "applyLandingHostDocuments");
          stream.emitFrame({
            kind: "upsert",
            draftId,
            revision: 5,
            storeSeq: 1,
            draft: newer,
            hasBinaryPayload: false,
          });
          await waitFor(() =>
            expect(applied).toHaveBeenCalledWith([
              { ...newer, mirrorStoreId: storeId },
            ]),
          );
          expect.soft(content()).toEqual(initial);
          await session.refresh();
          expect.soft(content()).toEqual(initial);
        }
      } finally {
        answer.resolve();
        await untilAborted(complete, testSignal);
      }
      expect(
        host.sent().filter((call) => call.method === "epic.create"),
      ).toHaveLength(1);
      if (!success) {
        expect(active()).toEqual({ kind: "draft", id: draftId });
        expect(content()).toEqual(initial);
        if (caret)
          useLandingDraftStore
            .getState()
            .setDraftSelection(draftId, { from: 2, to: 2 });
        if (arrival === "restart") {
          await flushLandingDraftProjection();
          await bound.desktop.disk.flush();
          const directory = bound.desktop.directory;
          await bound.close(true);
          draftRuntimeRegistry.resetForTesting();
          resetLandingDraftsForTests();
          bound = await openAccountWindow(true, directory);
          expect(content()).toEqual(initial);
          await mountSendingEditor(host, draftId, initial);
          session = acquireDraftMirrorSession({
            hostId: host.hostId,
            client: host.client,
            streamClient: null,
            timing: undefined,
          });
          bound.beforeClose(() => releaseDraftMirrorSession(host.hostId));
        }
        await session.refresh();
        await session.flush([draftId]);
        // The conflict may have moved this tab onto an independent draft.
        // The active editor must keep the text whose create was refused.
        const focused = active();
        if (focused?.kind !== "draft")
          throw new Error("lost the failed Send tab");
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find((d) => d.id === focused.id)?.content,
        ).toEqual(initial);
        await waitFor(() => expect(content()).toEqual(phone));
        expect(focused.id).not.toBe(draftId);
        expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
        const retry = await mountSendingEditor(host, focused.id, initial);
        await flushLandingDraftProjection();
        await untilAborted(
          sendBoundDraft(bound, focused.id, () => sendDraft(retry, focused.id)),
          testSignal,
        );
        expect(creates).toEqual([initial, initial]);
        expect(bases).not.toContain(newer.revision);
        expect(bases).not.toContain(undefined);
        expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
        expect(active()?.kind).toBe("epic");
        expect(content()).toEqual(phone);
        expect(rows.find((row) => row.draftId === draftId)).toEqual(newer);
        return;
      }
      expect(active()?.kind).toBe("epic");
      expect(useTabsStore.getState().stripOrder).toEqual([active()]);
      expect(landingMocks.navigate).toHaveBeenCalledTimes(1);
      const stop = startHeldLandingSends({
        clientFor: () => host.client,
        deleteClientFor: () => host.client,
      });
      try {
        await waitFor(() =>
          expect(useLandingDraftStore.getState().drafts).toMatchObject([
            { content: phone, closedOnThisDevice: true },
          ]),
        );
        checkOther?.();
        expect(content()).toBeUndefined();
        expect(active()?.kind).toBe("epic");
        expect(useTabsStore.getState().stripOrder).toEqual([active()]);
        expect(
          host.sent().some((call) => call.method === "drafts.delete"),
        ).toBe(false);
      } finally {
        stop();
      }
    },
  );
}
