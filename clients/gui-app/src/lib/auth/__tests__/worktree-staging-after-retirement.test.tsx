import { useEffect } from "react";
import { act, render } from "@testing-library/react";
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
const INTENT: WorktreeFolderIntent = {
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
};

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

async function mountRestoredLandingWorkspace(): Promise<void> {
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

  function RestoredWorkspace(): null {
    const workspace = useHomeWorkspaceSource(stagingKey, null, HOST_ID);
    useEffect(() => {
      if (
        workspace.capturedIntent === null &&
        workspace.folders.includes(WORKSPACE)
      ) {
        workspace.stageEntry(INTENT);
      }
    }, [workspace]);
    return null;
  }
  render(<RestoredWorkspace />);
}

describe("mounted landing worktree staging at account retirement", () => {
  shared.setupMainRetirementSuite();

  it.each([
    "outside logout after a failed attempt",
    "explicit sign-out",
  ] as const)("leaves no retired staging bucket on %s", async (logout) => {
    const host = shared.makeHost();
    const file = await shared.bindFile(host, true);
    await host.tokenStore.signIn(
      { token: TOKEN, refreshToken: "account-a-refresh" },
      shared.ACCOUNT_A,
    );
    vi.spyOn(host, "validateAuthTokenIdentity").mockResolvedValue({
      kind: "network-error",
    });
    vi.spyOn(host.deviceFlow, "start").mockResolvedValue(null);

    const session = new DesktopAuthSession();
    session.set({
      ...shared.signedInSnapshot(TOKEN, shared.PROFILE_A),
      status: "unverified",
    });
    const main = await DesktopStateTestMain.createWithSession(session);
    await shared.seedDistinct(main, "user-1", "saved-a");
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
    const key = worktreeIntentStagingKey("user-1");
    try {
      expect(localStorage.getItem(key)).toContain(WORKSPACE);
      if (logout === "outside logout after a failed attempt") {
        await act(async () => {
          await first.service.signIn();
        });
        expect(first.service.getLastError()).toBe("auth-launch-failed");
        expect(localStorage.getItem(key)).toContain(WORKSPACE);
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
        userId: "user-1",
      });

      const finishLogout = await terminal.received;
      act(finishLogout);

      expect(shared.windowFace(first).status).toBe("signed-out");
      expect(shared.windowFace(second).status).toBe("signed-out");
      expect(localStorage.getItem(key)).toBeNull();
      await main.flush();
      const reopened = await freshAccountRecords(main, "user-1");
      if (reopened === null)
        throw new Error("Could not reopen retired account records");
      for (const key of ACCOUNT_PREFERENCE_KEYS) {
        expect(reopened.records[key]?.value ?? null).toBeNull();
      }
    } finally {
      stopInvokes();
      stopRemoval();
    }
  });
});
