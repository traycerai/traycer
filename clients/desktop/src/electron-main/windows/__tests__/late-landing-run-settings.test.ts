import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landingSiblingFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { describe, expect, it } from "vitest";
import type { PerWindowLandingDraft } from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { DESKTOP_STATE_ROUTES } from "../../desktop-state/desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  systemDesktopStateClock,
} from "../../desktop-state/desktop-state-service";
import { LandingSendStore } from "../../desktop-state/landing-send-store";
import { nodeUndeliveredSendsFs } from "../../desktop-state/undelivered-sends-store";
import { DesktopStateStore } from "../desktop-state-store";
import { PerWindowState } from "../per-window-state";

const logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const content = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

async function openPair(filePath: string) {
  const session = new DesktopAuthSession();
  session.setVerified(
    {
      status: "signed-in",
      token: "synthetic-alice",
      profile: {
        userId: "alice",
        userName: "Alice",
        email: "alice@example.test",
      },
      credentialVersion: 0,
    },
    session.beginSet(),
  );
  const accounts = new DesktopStateAdmissions(session);
  const options = {
    directory: join(filePath, "..", "preferences"),
    clock: systemDesktopStateClock,
    logger,
  };
  const preferences = new DesktopStateService({
    ...options,
    routes: DESKTOP_STATE_ROUTES,
    fs: nodeDesktopStateFs,
  });
  const store = new DesktopStateStore({ filePath, logger });
  await preferences.load();
  await store.load();
  store.bindClearFence(preferences);
  const windows = new PerWindowState(store);
  windows.followAccounts(accounts);
  windows.followAcceptedClear(() => preferences.publishedClearRevision());
  const sends = new LandingSendStore({
    ...options,
    fs: nodeUndeliveredSendsFs,
    ledger: preferences,
  });
  windows.bindDeliveredLandingDrafts(sends);
  sends.bindDraftAccountSession(session);
  sends.load();
  const admission = accounts.current().admissionId;
  for (const windowId of ["writer", "peer"]) {
    expect(accounts.bind(windowId, admission, "alice", 0)).toBe(true);
    expect(await windows.bindLandingAccount(windowId, "alice", admission)).toBe(
      true,
    );
  }
  return {
    accounts,
    admission,
    close: async () => {
      sends.dispose();
      accounts.dispose();
      await store.flush();
      await preferences.flush();
    },
    sends,
    store,
    windows,
  };
}

describe("late landing run settings", () => {
  it.each(["ordinary", "sandbox"] as const)(
    "keeps D's run-settings key for W2's late successor after %s Send",
    async (lane) => {
      const directory = await mkdtemp(join(tmpdir(), "late-landing-settings-"));
      const world = await openPair(join(directory, "windows.json"));
      const id = "draft-d";
      const original: PerWindowLandingDraft = {
        id,
        content: content("submitted"),
        selection: null,
        lastTouchedAt: 1,
        settings: null,
        workspace: null,
        closed: false,
        mirrorHostId: "host",
        runSettingsKey: id,
      };
      const edited: PerWindowLandingDraft = {
        ...original,
        content: content("late edit"),
        lastTouchedAt: 2,
        localContentEdit: true,
        localContentEditId: "late-edit",
      };
      try {
        for (const windowId of ["writer", "peer"]) {
          await world.windows.update(windowId, {
            landingAdmissionId: world.admission,
            landingDraftEdits: [
              { kind: "create", draft: original, clearRevision: 0 },
            ],
          });
        }
        const writer = world.windows.get("writer").landingDrafts[0];
        if (!writer) throw new Error("W1 draft missing");
        if (lane === "ordinary") {
          const response = world.sends.call(
            {
              kind: "retire-draft",
              draftId: id,
              clearRevision: 0,
              hostDeleted: false,
              hostDelivered: true,
              deleteTarget: { hostId: "host", accountId: "alice" },
              confirmedAccountId: "alice",
              confirmedSource: {
                kind: "row",
                submittedFingerprint: landingSiblingFingerprint(writer),
                clearRevision: 0,
                writeAdmissionId: world.admission,
                ownershipEpoch: null,
              },
            },
            "writer",
            {
              canRetireConfirmed: (draft, account, source) =>
                world.windows.canRetireConfirmedLandingDraft(
                  "writer",
                  draft,
                  account,
                  source,
                ),
            },
          );
          expect(response.response.kind).toBe("draft-retired");
          await world.windows.removeDeliveredLandingDraft(id, "writer");
        } else {
          expect(
            await world.windows.removeStagedLandingDraft(
              "pending",
              "writer",
              "alice",
              world.admission,
              0,
              writer,
              () => true,
            ),
          ).toBe(true);
          expect(
            await world.windows.retireStagedLandingSource(
              "writer",
              "alice",
              world.admission,
              "pending",
              {
                windowId: "writer",
                draftId: id,
                clearRevision: 0,
                ownershipEpoch: null,
              },
              "host",
              () => true,
            ),
          ).toBe(true);
        }
        await world.windows.update("writer", {
          landingAdmissionId: world.admission,
          landingLineageEdits: [
            { kind: "retire", draftId: id, ownershipEpoch: null },
          ],
        });
        await world.store.flush();
        expect(world.windows.retiredLandingPickKeys("alice").has(id)).toBe(
          false,
        );

        const receipt = await world.windows.update("peer", {
          landingAdmissionId: world.admission,
          landingDraftEdits: [
            {
              kind: "set",
              draftId: id,
              ownershipEpoch: null,
              clearRevision: 0,
              siblingSequence: 2,
              siblingDraft: edited,
              fields: {
                content: edited.content,
                localContentEdit: true,
                localContentEditId: "late-edit",
              },
            },
          ],
        });
        const successor = world.windows.get("peer").landingDrafts[0];
        expect(successor?.id).not.toBe(id);
        expect(successor?.runSettingsKey).toBe(id);
        expect(world.windows.retiredLandingPickKeys("alice").has(id)).toBe(
          false,
        );
        expect(receipt.landingSiblingSaves).toMatchObject([
          { draftId: id, successorId: successor?.id, editId: "late-edit" },
        ]);
        await world.store.flush();
      } finally {
        await world.close();
        await rm(directory, { recursive: true, force: true });
      }
    },
  );
});
