import "../../../../__tests__/test-browser-apis";
import { editorHandleForPrompt } from "./use-landing-composer-actions.fixture";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import { describe, it, expect, vi } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
} from "@/lib/drafts/draft-mirror-coordinator";
import { drivenDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  flushLandingDraftProjection,
  installSurvivingLandingDraft,
  dropKeptLandingCopy,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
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
  installSavedVersion,
} from "./landing-account-window.fixture";
import {
  closingDraftCopyId,
  landingSiblingFingerprint,
} from "@traycer-clients/shared/landing-send-operations";
import { landingAuthoredDigest } from "@/lib/drafts/landing-authored-digest";
import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";

describe("unanswered desktop retirement list", () => {
  setupLandingAccountWindow();
  it.each(
    [0, 1].flatMap((minor) =>
      [
        "live",
        "sent",
        "discarded",
        "sent before restart",
        "different edit",
      ].map((lane) => ({ minor, lane })),
    ),
  )(
    "waits for main and retries without user activity on 1.$minor ($lane)",
    async ({ minor, lane }) => {
      const draftId = "held-during-create";
      const storeId = "7b1e74b5-7538-4ad8-b3af-c8905608523c";
      const editor = editorHandleForPrompt(PROMPT);
      const text = (s: string) => editorHandleForPrompt(s).getJSON();
      const other = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "second window unsent" }],
          },
        ],
      };
      let rows: DraftDocument[] = [];

      const checked: number[] = [];
      const retried = Promise.withResolvers<void>();
      let lists = 0;
      const host = createAccountHost({
        "epic.create": () => ({ roomInfo: null, task: null }),
        "drafts.list": () => {
          if (++lists === 2) retried.resolve();
          return {
            scopeId: null,
            storeId,
            drafts: [...rows],
            tombstones: [],
            snapshotSeq: 6,
          };
        },
        "drafts.deleteChecked": (input) => {
          if (
            !("kind" in input) ||
            input.draftId !== draftId ||
            input.storeId !== storeId
          )
            throw Error("unexpected delete");
          const { expectedRevision, operationId } = input;
          checked.push(expectedRevision);
          if (rows[0]?.revision !== expectedRevision)
            return { operationId, status: "conflict" };
          rows = [];
          return { operationId, status: "deleted" };
        },
      });
      host.signIn("user-a");
      registerPersonalDraftComputers("user-a", [host.hostId]);
      let bound = await installAccountLandingSendsMain(true);
      setLandingPlacementHostReader(() => host.hostId);
      const initial = await installSavedVersion({
        draftId,
        hostId: host.hostId,
        storeId,
        content: editor.getJSON(),
        state: "clean",
        pending: false,
        cloudRoute: false,
      });
      let main = bound.desktop;
      const peer = "move-destination";
      const preferences = bound.preferences;
      const w2 = main.openWindow(peer);
      preferences.openWindow(peer);
      const admission = preferences.admissions.current();
      expect(
        preferences.admissions.bind(peer, admission.admissionId, "user-a", 0),
      ).toBe(true);
      expect(
        await main.windows.bindLandingAccount(
          peer,
          "user-a",
          admission.admissionId,
        ),
      ).toBe(true);
      const writeId = admission.writeAdmissionId ?? admission.admissionId;
      await flushLandingDraftProjection();
      const local = main.windows.get("account-switch").landingDrafts[0];
      expect(local.id).toBe(draftId);
      const d2 = {
        ...initial,
        revision: 5,
        portable: { ...initial.portable, content: other },
      };
      const mirrorBase = {
        storeId,
        revision: d2.revision,
        digest: landingAuthoredDigest(d2),
        scope: canonicalJsonSha256([
          draftId,
          host.hostId,
          storeId,
          d2.revision,
          "user-a",
        ]),
      };

      await main.windows.update(peer, {
        landingAdmissionId: writeId,
        landingDraftEdits: [
          {
            kind: "create",
            draft: {
              ...local,
              content: other,
              localContentEditId: "second-window-edit",
              mirrorBase,
              authoredDigest: landingAuthoredDigest(d2),
            },
            clearRevision: 0,
          },
        ],
      });
      await main.disk.flush();
      rows = [d2];
      const { send, settled } = mountLanding(host);
      recordNegotiatedHostManifest(host.hostId, {
        "epic.create": { major: 1, minor: 2 },
        "drafts.list": { major: 2, minor: 2 },
        "drafts.upsert": { major: 2, minor: 1 },
        "drafts.deleteChecked": { major: 1, minor },
        "drafts.delete": { major: 1, minor: 0 },
      });
      await untilAborted(
        sendBoundDraft(bound, draftId, () => send(editor)),
        testSignal,
      );
      expect(settled).toHaveBeenCalledWith(true);
      await main.disk.flush();

      const copy = main.windows.get(peer).landingDrafts[0];
      expect(copy.id).not.toBe(draftId);
      expect(copy.content).toEqual(other);
      if (lane !== "live") {
        const sending = lane.startsWith("sent");
        const ans = w2.landingSends.call({
          kind: "retire-draft",
          draftId: copy.id,
          clearRevision: 0,
          hostDeleted: false,
          deleteTarget: null,
          ...(sending
            ? {
                hostDelivered: true,
                confirmedAccountId: "user-a",
                confirmedSource: {
                  submittedFingerprint: landingSiblingFingerprint(copy),
                  kind: "row",
                  clearRevision: 0,
                  ownershipEpoch: null,
                  writeAdmissionId: writeId,
                },
              }
            : {}),
        });
        expect(ans.kind).toBe("draft-retired");
        expect(main.store.retiredState(copy.id)).toBe("retired");
        await main.disk.flush();
      }

      // The host listing reached this window before main redirected the edit.
      const installEarlyCopy = () => {
        const sent = main
          .view()
          .deliveries.find((d) => d.draftId === draftId)?.sentLanding;
        if (!sent) throw new Error("missing delivery");
        const id = closingDraftCopyId(
          sent.accountId,
          draftId,
          sent.landing.operationId,
          "listed",
        );
        expect(installSurvivingLandingDraft(id, d2)).toBe(true);
        return id;
      };
      if (lane === "sent before restart") {
        const id = installEarlyCopy();
        await flushLandingDraftProjection();
        await main.disk.flush();
        expect(
          main.windows.get("account-switch").landingDrafts.map((d) => d.id),
        ).toContain(id);
        const directory = main.directory;
        await bound.close(true);
        draftRuntimeRegistry.resetForTesting();
        resetLandingDraftsForTests();
        bound = await openAccountWindow(true, directory);
        main = bound.desktop;
        // Cold bind must suffice even if another window already deleted D.
        expect(
          useLandingDraftStore.getState().drafts.map((d) => d.id),
        ).not.toContain(id);
      }
      const phone = text("phone changed the original");
      if (lane === "different edit")
        rows = [
          { ...d2, revision: 6, portable: { ...d2.portable, content: phone } },
        ];
      const shown = () =>
        useLandingDraftStore.getState().drafts.filter((r) => r.id !== copy.id);
      main.loseNextReply("account-switch", "list");
      lists = 0;
      const ready = Promise.withResolvers<void>();
      const stream = drivenDraftStreamClient(() => ready.resolve());
      const session = acquireDraftMirrorSession({
        hostId: host.hostId,
        client: host.client,
        streamClient: stream.client,
        timing: { retryBackoffMs: 50 },
      });
      bound.beforeClose(() => releaseDraftMirrorSession(host.hostId));
      await untilAborted(ready.promise, testSignal);
      expect(shown()).toEqual([]);
      expect(checked).toEqual([]);
      await untilAborted(retried.promise, testSignal);
      const deletable =
        minor === 1 && lane !== "live" && lane !== "different edit";
      if (deletable) await vi.waitFor(() => expect(checked).toEqual([5]));
      if (lane === "different edit")
        await vi.waitFor(() =>
          expect(shown()).toMatchObject([{ content: phone }]),
        );
      await session.refresh();
      await session.refresh();
      if (lane === "different edit")
        expect(shown()).toMatchObject([{ content: phone }]);
      else expect(shown()).toEqual([]);
      expect(checked).toEqual(deletable ? [5] : []);
      expect(rows).toHaveLength(deletable ? 0 : 1);
      expect(
        host.sent().filter((c) => c.method === "epic.create"),
      ).toHaveLength(1);
      expect(host.sent().filter((c) => c.method === "drafts.delete")).toEqual(
        [],
      );
      if (lane === "sent") {
        const id = installEarlyCopy();
        main.loseNextReply("account-switch", "list");
        dropKeptLandingCopy(draftId);
        expect(shown().map((d) => d.id)).toEqual([id]);
        stream.emitFrame({
          kind: "delete",
          draftId,
          revision: 6,
          storeSeq: 7,
          hasBinaryPayload: false,
        });
        await vi.waitFor(() => expect(shown()).toEqual([]));
      }
    },
  );
});
