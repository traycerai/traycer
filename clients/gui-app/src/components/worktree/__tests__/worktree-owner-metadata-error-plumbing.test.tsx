import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { WorktreeOwnerMetadataTooltip } from "@/components/worktree/worktree-owner-metadata";

// Keep OwnerWorkspaceMetadataContent real to test how both reads feed its
// single error prop.
vi.mock("@/components/worktree/worktree-owner-settings-header", () => ({
  WorktreeOwnerSettingsHeader: () => <span data-testid="settings-header" />,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

interface MetadataResult {
  readonly binding: null;
  readonly worktrees: readonly never[];
  readonly workspaces: readonly never[];
  readonly isPending: boolean;
  readonly error: HostRpcError | null;
  readonly hostUnavailable: boolean;
  readonly checkedAt: number | null;
  readonly isRefreshing: boolean;
  readonly refresh: () => Promise<void>;
}

function baseMetadataResult(): MetadataResult {
  return {
    binding: null,
    worktrees: [],
    workspaces: [],
    isPending: false,
    error: null,
    hostUnavailable: false,
    checkedAt: null,
    isRefreshing: false,
    refresh: () => Promise.resolve(),
  };
}

const metadataResult = vi.hoisted<{ current: MetadataResult }>(() => ({
  current: {
    binding: null,
    worktrees: [],
    workspaces: [],
    isPending: false,
    error: null,
    hostUnavailable: false,
    checkedAt: null,
    isRefreshing: false,
    refresh: () => Promise.resolve(),
  },
}));
vi.mock("@/hooks/worktree/use-worktree-owner-metadata-query", () => ({
  useWorktreeOwnerMetadata: () => metadataResult.current,
}));

interface OwnerPrResult {
  readonly references: readonly never[];
  readonly isPending: boolean;
  readonly error: boolean;
  readonly sendRefresh: () => void;
}

function baseOwnerPrResult(): OwnerPrResult {
  return {
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  };
}

const ownerPrResult = vi.hoisted<{ current: OwnerPrResult }>(() => ({
  current: {
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => undefined,
  },
}));
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ownerPrResult.current,
}));

const OPEN_DELAY_MS = 500;

function hoverIn(trigger: HTMLElement): void {
  // `useHover`'s open-delay timer lives on a native `mouseenter` listener
  // Floating UI attaches directly to the DOM node, gated on the pointer type
  // `onPointerEnter` (a React prop) just recorded - both have to fire, like a
  // real browser's compat mouse events would.
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  fireEvent.mouseEnter(trigger);
}

function settleOpenDelay(): void {
  act(() => {
    vi.advanceTimersByTime(OPEN_DELAY_MS * 2);
  });
}

function openTooltip(): void {
  render(
    <WorktreeOwnerMetadataTooltip
      trigger={
        <button type="button" data-testid="row">
          Chat row
        </button>
      }
      title="A chat with no linked workspace"
      hostId="host-1"
      epicId="epic-1"
      ownerId="owner-1"
      ownerKind="chat"
      supplementalContent={null}
      side="right"
    />,
  );
  hoverIn(screen.getByTestId("row"));
  settleOpenDelay();
}

describe("WorktreeOwnerMetadataTooltip error plumbing", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    metadataResult.current = baseMetadataResult();
    ownerPrResult.current = baseOwnerPrResult();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("shows the inline error when only the PR subscription errors, even though the workspace metadata read found nothing", () => {
    // A failed read cannot establish that the owner has no folder.
    ownerPrResult.current = { ...baseOwnerPrResult(), error: true };

    openTooltip();

    expect(screen.getByText("Unable to load folder details")).toBeTruthy();
    expect(screen.queryByText("No folder linked")).toBeNull();
  });

  it("still shows the inline error from the workspace metadata read alone (non-regression)", () => {
    metadataResult.current = {
      ...baseMetadataResult(),
      error: new HostRpcError({
        code: "RPC_ERROR",
        message: "Could not reach the worktree service.",
        requestId: "req-error",
        method: "worktree.listAllForHost",
        fatalDetails: null,
      }),
    };

    openTooltip();

    expect(screen.getByText("Unable to load folder details")).toBeTruthy();
  });

  it("does not show an error when neither read failed (non-regression)", () => {
    openTooltip();

    expect(screen.getByText("No folder linked")).toBeTruthy();
    expect(screen.queryByText("Unable to load folder details")).toBeNull();
  });
});
