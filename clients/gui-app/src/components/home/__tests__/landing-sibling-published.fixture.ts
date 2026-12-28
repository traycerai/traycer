import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { tabItemId } from "@/stores/tabs/layout";
import * as mirror from "@/lib/drafts/draft-mirror-coordinator";
import {
  mirrorComputer,
  checkedComputerDrafts,
  CHECKED_DRAFT_MANIFEST,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

import { drainLandingSiblingSaves as drain } from "@/stores/home/landing-draft-store";
import { captureSentLanding } from "@/lib/persist/confirmed-landing-source";
import "fake-indexeddb/auto";
import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import {
  setupLandingComposerActions,
  TEST_HOST_ID,
} from "./use-landing-composer-actions.fixture";
import {
  ACCOUNT,
  SOURCE,
  DESTINATION,
  mountMarkedEditor,
} from "./marked-draft-move-desktop.fixture";
import { openBoundLandingWindow } from "./bound-landing-window.fixture";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { act } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  landingDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function expectCompetingDrafts(
  successor: string | undefined,
  redirect: boolean,
): void {
  const { drafts } = useLandingDraftStore.getState();
  expect(drafts).toHaveLength(2);
  const edited = redirect
    ? "original marked draft newer later"
    : "original marked draft newer";
  expect(drafts.find((row) => row.id === successor)?.content).toEqual(
    typed(edited),
  );
  expect(drafts.find((row) => row.id !== successor)?.content).toEqual(
    typed("another device"),
  );
}

export function checkPublishedSibling(order: "ordinary" | "early"): void {
  setupLandingComposerActions();
  it.for([
    ...[0, 1].flatMap((minor) =>
      [false, true].map((competing) => ({ minor, competing, order })),
    ),
    {
      minor: 1,
      competing: false,
      order: order === "early" ? "edited" : "eight",
    },
  ])(
    "keeps one published edit after an older Send on delete 1.$minor (newer phone edit=$competing, order=$order)",
    async ({ minor, competing, order }, { signal }) => {
      const redirect = ["early", "edited"].includes(order);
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
      const id = crypto.randomUUID();

      const computer = checkedComputerDrafts(TEST_HOST_ID, ACCOUNT);
      computer.rows.set(id, {
        ...landingDocument(id, 1, "original marked draft"),
        ownerHostId: TEST_HOST_ID,
        adoption: { state: "adopted", hostId: TEST_HOST_ID },
      });
      recordNegotiatedHostManifest(TEST_HOST_ID, {
        ...CHECKED_DRAFT_MANIFEST,
        "drafts.deleteChecked": { major: 1, minor },
      });
      mirror.bindLandingAdoptionHost(TEST_HOST_ID);
      const host = mirrorComputer(mirror, computer);
      bound.beforeClose(host.release);
      await host.listed;
      const state = useLandingDraftStore.getState;
      const get = () => state().drafts.find((d) => d.id === id);
      actions.openDraft(id);
      await flushLandingDraftProjection();
      const original = desktop.windows
        .get(DESTINATION)
        .landingDrafts.find((d) => d.id === id);
      if (!original) throw new Error("missing submitted row");
      const writeAdmissionId =
        admission.writeAdmissionId ?? admission.admissionId;
      await desktop.windows.update(SOURCE, {
        landingAdmissionId: writeAdmissionId,
        landingDraftEdits: [
          { kind: "create", draft: original, clearRevision: 0 },
        ],
      });
      const initial = get();
      if (!initial) throw new Error("missing initial row");
      const target = captureSentLanding(initial, ACCOUNT);
      if (!target) throw new Error("missing host version");
      const { runtime, editor } = await mountMarkedEditor(bound, signal, id);
      tabCommandCoordinator.installSourceReconciliation();
      const ref = { kind: "draft" as const, id };
      const refs = [ref];
      useTabsStore.setState({
        items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
        stripOrder: refs,
        activeItemId: tabItemId(ref),
      });
      const focus = () => selectHostFocusedRef(useTabsStore.getState())?.id;
      act(() => {
        editor.focusAtEnd("hold-view");
        editor.insertPlainText(" newer");
      });
      runtime.flush();
      await host.session.flush([id]);
      await flushLandingDraftProjection();
      expect(get()?.hostRevision).toBe(2);
      expect(focus()).toBe(id);
      const resume = Promise.withResolvers<void>();
      const hostContent = () => {
        const row = computer.rows.get(id);
        if (row?.kind !== "landing") throw new Error("missing landing draft");
        return row.portable.content;
      };
      const delayProjection = async () => {
        const entered = Promise.withResolvers<void>();
        const update = desktop.windows.update.bind(desktop.windows);
        const spy = vi
          .spyOn(desktop.windows, "update")
          .mockImplementation(async (window, patch) => {
            if (window === DESTINATION && patch.landingDraftEdits?.length) {
              entered.resolve();
              await untilAborted(resume.promise, signal);
            }
            return update(window, patch);
          });
        bound.beforeClose(() => {
          resume.resolve();
          spy.mockRestore();
        });
        act(() => {
          editor.focusAtEnd("hold-view");
          editor.insertPlainText(" later");
        });
        runtime.flush();
        await host.session.flush([id]);
        await untilAborted(entered.promise, signal);
        expect(computer.rows.get(id)?.revision).toBe(3);
        expect(
          desktop.windows.get(DESTINATION).landingDrafts[0]?.content,
        ).not.toEqual(hostContent());
      };
      if (redirect) await delayProjection();
      if (competing)
        computer.rows.set(id, {
          ...landingDocument(id, 4, "another device"),
          ownerHostId: TEST_HOST_ID,
          adoption: { state: "adopted", hostId: TEST_HOST_ID },
        });
      mirror.bindLandingAdoptionHost(null);
      if (order === "eight") desktop.hold(DESTINATION);
      const sent = writer.landingSends.call({
        kind: "retire-draft",
        draftId: id,
        clearRevision: 0,
        deleteTarget: target,
        hostDeleted: false,
        hostDelivered: true,
        confirmedAccountId: ACCOUNT,
        confirmedSource: {
          submittedFingerprint: landingSiblingFingerprint(original),
          kind: "row",
          clearRevision: 0,
          ownershipEpoch: null,
          writeAdmissionId,
        },
      });
      expect(sent.kind).toBe("draft-retired");
      const beforeProjection = async () => {
        if (order === "eight") {
          for (let i = 0; i < 8; i++) {
            act(() => editor.insertPlainText(String(i)));
            runtime.flush();
            await flushLandingDraftProjection();
          }
          act(() => desktop.deliver(DESTINATION));
        }
        if (!redirect) return;
        await host.session.refresh();
        if (order === "edited") {
          const listed = state().drafts.find(
            (row) => row.id !== id && row.closedOnThisDevice,
          );
          if (!listed) throw new Error("missing early copy");
          state().setDraftContent(
            listed.id,
            {
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "edited here" }],
                },
              ],
            },
            null,
          );
        }
      };
      await beforeProjection();
      resume.resolve();
      await flushLandingDraftProjection();
      await drain();
      await flushLandingDraftProjection();
      await desktop.disk.flush();
      if (redirect && !competing) {
        expect(
          desktop.windows.get(DESTINATION).landingDrafts.map((d) => d.content),
        ).toContainEqual(hostContent());
      }
      expect(await mirror.deleteDeliveredLandingDraft(target, id, null)).toBe(
        "conflict",
      );
      await host.session.refresh();
      expect(computer.deletes).toEqual([]);
      if (order === "edited") {
        expect(state().drafts).toHaveLength(2);
        expect(
          state().drafts.some((row) =>
            JSON.stringify(row.content).includes("edited here"),
          ),
        ).toBe(true);
        return;
      }
      expect(state().drafts).toHaveLength(competing ? 2 : 1);
      mirror.bindLandingAdoptionHost(TEST_HOST_ID);
      await mirror.adoptUnadoptedLandingDraftsForHost(TEST_HOST_ID, null);
      await host.session.flush(null);
      await flushLandingDraftProjection();
      await desktop.disk.flush();
      expect(focus()).toBe(state().activeDraftId);
      const successor = focus();
      expect(successor).not.toBe(id);
      await host.session.refresh();
      if (competing) {
        expectCompetingDrafts(successor, redirect);
        expect(computer.rows.get(id)?.revision).toBe(4);
        expect(computer.deletes).toEqual([]);
        return;
      }
      expect(state().drafts.map((d) => d.id)).toEqual([successor]);
      if (minor === 0) {
        await bound.close(true);
        const reopened = await open(desktop.directory);
        const nextHost = mirrorComputer(mirror, computer);
        reopened.beforeClose(nextHost.release);
        await nextHost.listed;
        expect(state().drafts.map((d) => d.id)).toEqual([successor]);
        expect(computer.deletes).toEqual([]);
        expect(computer.rows.has(id)).toBe(true);
        recordNegotiatedHostManifest(TEST_HOST_ID, {
          ...CHECKED_DRAFT_MANIFEST,
          "drafts.deleteChecked": { major: 1, minor: 1 },
        });
        await nextHost.session.refresh();
      }
      await vi.waitFor(() => expect(computer.deletes).toEqual([id]));
      expect([...computer.rows.keys()]).toEqual([successor]);
      expect(computer.deletes).toEqual([id]);
      const checkAfterRestart = async () => {
        if (minor !== 1) return;
        await flushLandingDraftProjection();
        await desktop.disk.flush();
        await bound.close(true);
        const reopened = await open(desktop.directory);
        expect(state().drafts.map((row) => row.id)).toEqual([successor]);
        await reopened.close(true);
      };
      await checkAfterRestart();
    },
  );
}
