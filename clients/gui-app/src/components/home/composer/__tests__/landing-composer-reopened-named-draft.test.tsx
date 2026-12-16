import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { readinessCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import {
  HOST_ID,
  LANDING_SURFACE,
  TYPED,
  WORK_PROFILE,
  composerPlacedHostId,
  mountComposer,
  setComposerPlacementFollowsEffective,
  sharedComposerMocks,
  toolbar,
} from "./landing-composer-real-actions-harness";

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

const { host, createEpic } = sharedComposerMocks();

const MAC_ID = "studio-mac";
const SANDBOX_HOST_ID = "new-sandbox-host";

/** A "Set up with an agent" draft: named for an offline Mac, closed in Drafts. */
function installMacDraft(id: string): DraftInventoryRow {
  useLandingDraftStore.getState().installLandingDraft({
    id,
    content: TYPED,
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: MAC_ID,
    durability: "in-memory",
  });
  return {
    kind: "landing",
    id,
    preview: "Set up a simulator",
    content: TYPED,
    lastTouchedAt: 1,
    open: false,
    foreign: false,
    ownerHostId: null,
  };
}

function DraftsListRow(props: { readonly row: DraftInventoryRow }) {
  const { openRow } = useDraftInventoryActions(HOST_ID, "avatar_menu");
  return (
    <button type="button" onClick={() => openRow(props.row, "pointer", false)}>
      Reopen from Drafts
    </button>
  );
}

function namedHostOf(id: string): string | null | undefined {
  return useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
    ?.namedHostId;
}

function mountFromDrafts(id: string) {
  const row = installMacDraft(id);
  return mountComposer(id, <DraftsListRow row={row} />);
}

async function waitForSendEnabled(): Promise<void> {
  act(() => commitProfileSelection(toolbar(), WORK_PROFILE));
  const installEditor = host.installEditor;
  const editContent = host.editContent;
  if (installEditor === null || editContent === null) {
    throw new Error("the ready landing composer did not mount");
  }
  act(() => installEditor());
  act(() => editContent(TYPED, { from: 1, to: 1 }));
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled,
    ).toBe(false),
  );
}

beforeEach(() => {
  setComposerPlacementFollowsEffective(true);
  useAddHostDialogStore.getState().closeDialog();
  host.useRealSend = true;
  host.poolControlsEnabled = true;
  host.poolUser = userWith(
    userSubscription({
      totalPlanCredits: 100,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 100,
    }),
    [teamSubscription(100)],
  );
  host.poolCatalogue = readinessCatalogue({
    warm: 0,
    coldCreateMeasuredMs: 60_000,
  });
});

describe("a draft named for an away Mac on Traycer cloud", () => {
  it("keeps the Mac's box at its first open, with neither button", () => {
    mountTestSelectionAuthority({ hosts: [] });
    mountFromDrafts("mac-first-open");

    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
  });

  it("offers both buttons once reopened from Drafts, and Start a sandbox places the draft on the new sandbox", async () => {
    const authority = mountTestSelectionAuthority({ hosts: [] });
    host.poolCreateSandbox.mockImplementation(() => {
      host.poolDirectoryEntry = sandboxHostEntry(SANDBOX_HOST_ID, {
        id: "new-sandbox",
        name: "Personal",
      });
      authority.publishFleet(
        [
          {
            hostId: SANDBOX_HOST_ID,
            kind: "sandbox",
            teamOwned: false,
            route: "relay" as const,
          },
        ],
        null,
      );
      authority.connectComputer(SANDBOX_HOST_ID);
      for (const listener of host.poolDirectoryListeners) listener();
      return Promise.resolve({
        kind: "ok",
        accepted: {
          sandboxId: "new-sandbox",
          hostId: SANDBOX_HOST_ID,
          sandbox: sandboxSummaryFixture({
            id: "new-sandbox",
            hostId: SANDBOX_HOST_ID,
            state: "creating",
            wakeBudgetMs: 60_000,
          }),
        },
      });
    });
    mountFromDrafts("mac-reopened-sandbox");

    fireEvent.click(screen.getByRole("button", { name: "Reopen from Drafts" }));
    const start = await screen.findByRole("button", {
      name: "Start a sandbox",
    });
    expect(
      screen.getByRole("button", { name: "Connect a computer" }),
    ).toBeTruthy();
    await userEvent.click(start);

    await waitFor(() => expect(namedHostOf("mac-reopened-sandbox")).toBeNull());
    await waitForSendEnabled();
    expect(composerPlacedHostId()).toBe(SANDBOX_HOST_ID);
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(host.poolCreateSandbox).toHaveBeenCalledOnce();
  });

  it("keeps the draft named for the Mac while the sandbox it started is still being created", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    host.poolCreateSandbox.mockReturnValue(new Promise(() => undefined));
    mountFromDrafts("mac-reopened-creating");

    fireEvent.click(screen.getByRole("button", { name: "Reopen from Drafts" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Start a sandbox" }),
    );
    await waitFor(() => expect(host.poolCreateSandbox).toHaveBeenCalledOnce());

    expect(namedHostOf("mac-reopened-creating")).toBe(MAC_ID);
    expect(composerPlacedHostId()).toBe(MAC_ID);
  });

  it("keeps the draft named for the Mac when the sandbox start fails", async () => {
    mountTestSelectionAuthority({ hosts: [] });
    host.poolCreateSandbox.mockResolvedValue({
      kind: "network-error",
      detail: "offline",
    });
    mountFromDrafts("mac-reopened-failed");

    fireEvent.click(screen.getByRole("button", { name: "Reopen from Drafts" }));
    const start = await screen.findByRole("button", {
      name: "Start a sandbox",
    });
    await userEvent.click(start);
    await waitFor(() => expect(host.poolCreateSandbox).toHaveBeenCalledOnce());
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));

    expect(namedHostOf("mac-reopened-failed")).toBe(MAC_ID);
    expect(screen.getByRole("button", { name: "Start a sandbox" })).toBe(start);
  });

  it("releases the draft from the Mac on Connect a computer, so the computer that connects takes it", async () => {
    const authority = mountTestSelectionAuthority({ hosts: [] });
    mountFromDrafts("mac-reopened-connect");

    fireEvent.click(screen.getByRole("button", { name: "Reopen from Drafts" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Connect a computer" }),
    );

    expect(useAddHostDialogStore.getState().open).toBe(true);
    expect(namedHostOf("mac-reopened-connect")).toBeNull();

    authority.publishFleet(
      [
        {
          hostId: HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      null,
    );
    authority.connectComputer(HOST_ID);
    authority.succeedDial(HOST_ID);
    expect(authority.snapshot().effectiveHostId).toBe(HOST_ID);

    await waitForSendEnabled();
    expect(composerPlacedHostId()).toBe(HOST_ID);
    expect(
      screen.queryByRole("button", { name: "Start a sandbox" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
  });

  it("pins the Team chooser sandbox and sends the real landing task to its ready host", async () => {
    host.poolGetTeamEnvironment.mockResolvedValue({
      kind: "ok",
      environmentId: "team-env",
    });
    const authority = mountTestSelectionAuthority({ hosts: [] });
    host.poolCreateSandbox.mockImplementation(() => {
      host.poolDirectoryEntry = sandboxHostEntry("team-host", {
        id: "team-sandbox",
        name: "Acme",
      });
      authority.publishFleet(
        [
          {
            hostId: "team-host",
            kind: "sandbox",
            teamOwned: true,
            route: "relay" as const,
          },
        ],
        null,
      );
      authority.connectComputer("team-host");
      for (const listener of host.poolDirectoryListeners) listener();
      return Promise.resolve({
        kind: "ok",
        accepted: {
          sandboxId: "team-sandbox",
          hostId: "team-host",
          sandbox: sandboxSummaryFixture({
            id: "team-sandbox",
            hostId: "team-host",
            state: "creating",
            wakeBudgetMs: 60_000,
            environmentId: "team-env",
          }),
        },
      });
    });
    mountFromDrafts("mac-team-sandbox");
    fireEvent.click(screen.getByRole("button", { name: "Reopen from Drafts" }));
    const trigger = await screen.findByRole("button", {
      name: "Host: none selected",
    });
    fireEvent.pointerDown(trigger, { button: 0 });
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /New acme sandbox/i }),
    );

    await waitFor(() =>
      expect(
        useSurfaceHostSelectionStore.getState().selections[LANDING_SURFACE],
      ).toBe("team-host"),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send" })).toBeTruthy(),
    );
    expect(host.poolCreateSandbox).toHaveBeenCalledOnce();
    expect(host.poolCreateSandbox.mock.calls[0]?.[0].environmentId).toBe(
      "team-env",
    );
    await waitForSendEnabled();
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    expect(host.sendDisabledHint).toBeNull();
    createEpic.mockResolvedValue({});
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(createEpic).toHaveBeenCalledOnce());
    expect(host.createDispatchHostIds).toEqual(["team-host"]);
  });
});
