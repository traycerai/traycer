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
import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { landingDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  applyLandingHostDocument,
  drainLandingSiblingSaves,
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

vi.mock("electron", () => ({ dialog: {} }));
vi.mock("../../../../../desktop/src/config", () => ({ config: {} }));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

describe("delivery to a second open window", () => {
  setupLandingComposerActions();
  it.for(["queued", "after notice", "background", "typed"])(
    "distinguishes a host echo from typing (%s)",
    async (lane, { signal }) => {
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
      const first = landingDocument(id, 1, "original marked draft");
      const second = landingDocument(
        id,
        2,
        "changed after the original was seen",
      );
      expect(applyLandingHostDocument(first, first.portable.content)).toBe(
        true,
      );
      actions.openDraft(id);
      await flushLandingDraftProjection();
      const original = desktop.windows.get(DESTINATION).landingDrafts[0];
      const submitted = {
        ...original,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "changed after the original was seen" },
              ],
            },
          ],
        },
      };
      const writeAdmissionId =
        admission.writeAdmissionId ?? admission.admissionId;
      await desktop.windows.update(SOURCE, {
        landingAdmissionId: writeAdmissionId,
        landingDraftEdits: [
          { kind: "create", draft: submitted, clearRevision: 0 },
        ],
      });
      const mounted =
        lane === "background"
          ? null
          : await mountMarkedEditor(bound, signal, id);
      if (!mounted) actions.clearActiveDraft();
      desktop.hold(DESTINATION);
      const echo = () =>
        applyLandingHostDocument(second, second.portable.content);
      if (lane !== "after notice") {
        expect(echo()).toBe(true);
        const view = useLandingDraftStore
          .getState()
          .drafts.find((r) => r.id === id);
        expect(view?.localContentEditId).toBeUndefined();
        expect(view?.content).toEqual(submitted.content);
        expect(
          desktop.windows.get(DESTINATION).landingDrafts[0].content,
        ).toEqual(original.content);
        mounted?.editor.projectHostDraft(second.portable.content, null, true, {
          resetHistory: true,
          applySelection: true,
          applySelectionIfEquivalent: false,
        });
      }
      if (lane === "typed")
        act(() => {
          mounted?.editor.focusAtEnd("hold-view");
          mounted?.editor.insertPlainText(" plus local");
        });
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
      act(() => desktop.deliver(DESTINATION));
      if (lane === "after notice") expect(echo()).toBe(false);
      await drainLandingSiblingSaves();
      expect(
        useLandingDraftStore.getState().drafts.some((row) => row.id === id),
      ).toBe(false);
      await flushLandingDraftProjection();
      await desktop.disk.flush();
      const rows = useLandingDraftStore.getState().drafts;
      expect(rows).toHaveLength(lane === "typed" ? 1 : 0);
      if (lane === "typed") {
        expect(JSON.stringify(rows[0].content)).toContain(
          "changed after the original was seen plus local",
        );
        expect(rows[0].localContentEditId).toBeDefined();
      }
      expect(
        desktop.windows
          .get(DESTINATION)
          .landingDrafts.map((row) => row.content),
      ).toEqual(rows.map((row) => row.content));
    },
  );
});
