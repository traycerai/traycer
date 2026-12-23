import { useEffect } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { WorktreeFolderIntent } from "@traycer/protocol/host/worktree-schemas";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import {
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { ACCOUNT_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import { worktreeIntentStagingKey } from "@/lib/persist/keys";
import * as shared from "./main-owns-retirement.fixture";

const TOKEN = "account-a-token";
const HOST_ID = "local-host-a";
const WORKSPACE = "/repo/restored-draft";
const ADDED_WORKSPACE = "/repo/fresh-folder";
const INTENT = {
  kind: "worktree",
  workspacePath: WORKSPACE,
  repoIdentifier: null,
  isPrimary: true,
  branch: {
    type: "new",
    name: "feature",
    source: "main",
    carryUncommittedChanges: false,
  },
  scripts: null,
} satisfies WorktreeFolderIntent;

function holdTerminalDelivery(authSession: shared.WindowAuthSession) {
  const received = Promise.withResolvers<() => void>();
  return {
    received: received.promise,
    bridge: {
      ...authSession,
      onChange: (handler) =>
        authSession.onChange((projection) => {
          if (
            projection.status === "signed-out" &&
            projection.credentialEnd?.retired === true
          ) {
            received.resolve(() => handler(projection));
          } else {
            handler(projection);
          }
        }),
    } satisfies shared.WindowAuthSession,
  };
}

async function mountRestoredLandingWorkspace() {
  const { useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store");
  const { useHomeWorkspaceSource } =
    await import("@/components/home/host-workspace-selector/use-home-workspace-source");
  const draft = useLandingDraftStore.getState();
  const draftId = draft.createDraft(null);
  draft.addDraftResolvedFolders(draftId, [
    {
      path: WORKSPACE,
      name: "restored-draft",
      repoIdentifier: null,
      hostId: HOST_ID,
    },
  ]);
  const stagingKey = { surface: "landing", hostId: HOST_ID, draftId } as const;

  function RestoredWorkspace() {
    const workspace = useHomeWorkspaceSource(stagingKey, null, HOST_ID, null);
    useEffect(() => {
      if (
        workspace.capturedIntent === null &&
        workspace.folders.includes(WORKSPACE)
      ) {
        workspace.seedEntry(INTENT);
      }
      if (workspace.folders.includes(ADDED_WORKSPACE)) {
        const entry = workspace.capturedIntent?.entries.find(
          (entry) => entry.workspacePath === ADDED_WORKSPACE,
        );
        if (entry === undefined) {
          workspace.seedEntry({ ...INTENT, workspacePath: ADDED_WORKSPACE });
        }
      }
    }, [workspace]);
    return (
      <>
        <button
          type="button"
          onClick={() =>
            workspace.addResolvedFolders([
              {
                path: ADDED_WORKSPACE,
                name: "fresh-folder",
                repoIdentifier: null,
                hostId: HOST_ID,
              },
            ])
          }
        >
          Add folder
        </button>
        <button
          type="button"
          onClick={() => {
            workspace.stageEntry({
              ...INTENT,
              branch: { ...INTENT.branch, name: "fresh-branch" },
            });
          }}
        >
          Pick a branch
        </button>
      </>
    );
  }
  return render(<RestoredWorkspace />);
}

describe("mounted landing worktree staging at account retirement", () => {
  shared.setupMainRetirementSuite();

  it.each([
    {
      logout: "outside logout after a failed attempt",
      account: shared.ACCOUNT_A,
      profile: shared.PROFILE_A,
    },
    {
      logout: "explicit sign-out",
      account: shared.ACCOUNT_B,
      profile: shared.PROFILE_B,
    },
    {
      logout: "outside logout",
      account: shared.ACCOUNT_B,
      profile: shared.PROFILE_B,
    },
  ] as const)(
    "leaves no retired staging bucket for $account.id on $logout",
    async ({ logout, account, profile }) => {
      const host = shared.makeHost();
      const file = await shared.bindFile(host, true);
      await host.tokenStore.signIn(
        { token: TOKEN, refreshToken: "account-a-refresh" },
        account,
      );
      vi.spyOn(host, "validateAuthTokenIdentity").mockResolvedValue({
        kind: "network-error",
      });
      vi.spyOn(host.deviceFlow, "start").mockResolvedValue(null);

      const session = new DesktopAuthSession();
      session.set({
        ...shared.signedInSnapshot(TOKEN, profile),
        status: "unverified",
      });
      const main = await DesktopStateTestMain.createWithSession(session);
      await shared.seedDistinct(main, account.id, "saved");
      const bus = shared.createBus(session);
      const terminal = holdTerminalDelivery(bus.api());
      const first = await shared.openWindow(host, main.bridge, terminal.bridge);
      await mountRestoredLandingWorkspace();
      const second = await shared.openWindow(
        host,
        main.openWindow("window-2"),
        bus.api(),
      );
      const pair = { host, main, session, bus, file, first, second };
      shared.pairs.push(pair);
      const stopRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const stopInvokes = shared.registerAuthTokenStoreInvokes(pair);
      const key = worktreeIntentStagingKey(account.id);
      try {
        await vi.waitFor(async () => {
          expect(await shared.stagedOnDisk(main, account.id)).toContain(
            WORKSPACE,
          );
        });
        if (logout === "outside logout after a failed attempt") {
          await act(async () => {
            await first.service.signIn();
          });
          expect(first.service.getLastError()).toBe("auth-launch-failed");
          expect(await shared.stagedOnDisk(main, account.id)).toContain(
            WORKSPACE,
          );
        }

        await act(async () => {
          if (logout === "explicit sign-out") {
            expect(await first.service.signOut()).toBe(true);
          } else {
            await shared.removeOutside(pair);
          }
          await terminal.received;
        });
        expect(shared.windowFace(first)).toEqual({
          status: "unverified",
          userId: account.id,
        });

        const finishLogout = await terminal.received;
        act(finishLogout);

        expect(shared.windowFace(first).status).toBe("signed-out");
        expect(shared.windowFace(second).status).toBe("signed-out");
        expect(localStorage.getItem(key)).toBeNull();
        expect(localStorage.getItem(worktreeIntentStagingKey(null))).toBeNull();
        await main.flush();
        const reopened = await freshAccountRecords(main, account.id);
        if (reopened === null)
          throw new Error("Could not reopen retired account records");
        for (const key of ACCOUNT_PREFERENCE_KEYS) {
          expect(reopened.records[key]?.value ?? null).toBeNull();
        }
      } finally {
        stopInvokes();
        stopRemoval();
      }
    },
  );

  it("suppresses retired A1 staging in A2 while the preference cutoff is held", async () => {
    const lane = await shared.openHeldLane();
    lane.hold.left = 0;
    const first = await shared.openWindow(
      lane.host,
      lane.bridge,
      lane.bus.api(),
    );
    const workspace = await mountRestoredLandingWorkspace();
    const a2 = "account-a2-token";
    const admissionId = lane.admissions.current().admissionId;
    lane.hold.left = 1;
    const blockingWrite = lane.bridge.setItem({
      requestId: "hold-a1-retirement",
      id: { key: shared.SURFACE, accountId: "user-1" },
      value: shared.surfacePick("last-a1-write"),
      admissionId,
    });
    try {
      await vi.waitFor(() => expect(lane.hold.held).toBe(1));
      await act(async () => {
        await lane.file.store.deleteIfAccount("user-1", undefined);
        await shared.signInAs(first, lane.host, a2);
      });
      expect(lane.session.get().token).toBe(a2);

      await act(async () => {
        shared.releaseHold(lane.hold);
        await blockingWrite;
        await lane.service.flush();
      });

      expect(first.service.getCurrentSessionSnapshot().token).toBe(a2);
      expect(lane.admissions.current().admissionId).toBeGreaterThan(
        admissionId,
      );
      expect(await shared.stagedInDirectory(lane.directory, "user-1")).toBe(
        "null",
      );

      const staged = async (): Promise<string> => {
        await lane.service.flush();
        return shared.stagedInDirectory(lane.directory, "user-1");
      };
      fireEvent.click(workspace.getByRole("button", { name: "Add folder" }));
      await vi.waitFor(async () => {
        expect(await staged()).toContain(ADDED_WORKSPACE);
      });
      expect(await staged()).not.toContain(WORKSPACE);

      fireEvent.click(workspace.getByRole("button", { name: "Pick a branch" }));
      await vi.waitFor(async () => {
        expect(await staged()).toContain('"name":"fresh-branch"');
      });
    } finally {
      if (lane.hold.release !== null) shared.releaseHold(lane.hold);
      await blockingWrite;
      first.unmount();
      lane.disposeRemovalIpc();
    }
  });
});
