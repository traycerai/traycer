import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorktreeOwnerMetadataTooltip } from "@/components/worktree/worktree-owner-metadata";

vi.mock("@/components/worktree/worktree-owner-settings-header", () => ({
  WorktreeOwnerSettingsHeader: () => <span data-testid="settings-header" />,
}));
// With motion on, the card mounts through a real transition that the fake
// clock would also have to drive; this file is not about that transition.
vi.mock("@/lib/animation/use-motion-enabled", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/animation/use-motion-enabled")>();
  return {
    ...actual,
    useMotionEnabled: () => false,
    useMotionPreference: () => false,
  };
});
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  // Truthy: a null client disables the Refresh button, which would make the
  // press in the refresh test vacuous.
  useHostClientForHostId: () => ({}),
}));

interface MetadataResult {
  readonly binding: null;
  readonly worktrees: readonly never[];
  readonly workspaces: readonly never[];
  readonly isPending: boolean;
  readonly error: null;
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
const readMetadata = vi.fn(baseMetadataResult);
vi.mock("@/hooks/worktree/use-worktree-owner-metadata-query", () => ({
  useWorktreeOwnerMetadata: () => readMetadata(),
}));

const sendRefresh = vi.fn();
vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerListPrReferences: () => ({
    references: [],
    isPending: false,
    error: false,
    sendRefresh: () => {
      sendRefresh();
    },
  }),
}));

const OPEN_DELAY_MS = 500;
const REFRESH_SPINNER_TIMEOUT_MS = 20_000;

function hoverIn(trigger: HTMLElement): void {
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  fireEvent.mouseEnter(trigger);
}

function settle(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function pressR(): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "r", cancelable: true });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

function renderScene(): HTMLElement {
  render(
    <WorktreeOwnerMetadataTooltip
      trigger={
        <button type="button" data-testid="row">
          Chat row
        </button>
      }
      title="A chat"
      hostId="host-1"
      epicId="epic-1"
      ownerId="owner-1"
      ownerKind="chat"
      supplementalContent={null}
      side="right"
    />,
  );
  return screen.getByTestId("row");
}

/**
 * Refresh is a press only: a bare "r" typed anywhere in the window must reach
 * the text box it was meant for, so the card may not claim it.
 */
describe("WorktreeOwnerMetadataTooltip", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    sendRefresh.mockClear();
    readMetadata.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("waits for the card to open before subscribing to workspace metadata", () => {
    const row = renderScene();
    expect(readMetadata).not.toHaveBeenCalled();
    hoverIn(row);
    settle(OPEN_DELAY_MS);
    expect(readMetadata).toHaveBeenCalled();
  });

  it("keeps a pending refresh disabled across closing and reopening", async () => {
    const pending = Promise.withResolvers<void>();
    readMetadata.mockReturnValue({
      ...baseMetadataResult(),
      refresh: () => pending.promise,
    });
    const row = renderScene();
    hoverIn(row);
    settle(OPEN_DELAY_MS);
    fireEvent.click(screen.getByTestId("owner-workspace-refresh"));
    fireEvent.mouseLeave(row);
    fireEvent.keyDown(document, { key: "Escape" });
    settle(OPEN_DELAY_MS);
    expect(screen.queryByRole("dialog")).toBeNull();

    hoverIn(row);
    settle(OPEN_DELAY_MS);
    const refresh = screen.getByTestId("owner-workspace-refresh");
    expect(refresh.hasAttribute("disabled")).toBe(true);
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(refresh.hasAttribute("disabled")).toBe(false);
  });

  it('refreshes on a press of Refresh and leaves a typed "r" alone', async () => {
    const row = renderScene();
    hoverIn(row);
    settle(OPEN_DELAY_MS);

    fireEvent.click(screen.getByTestId("owner-workspace-refresh"));
    expect(sendRefresh).toHaveBeenCalledTimes(1);

    const typedR = pressR();
    expect(sendRefresh).toHaveBeenCalledTimes(1);
    expect(typedR.defaultPrevented).toBe(false);

    // Let the refresh spinner's safety timeout fire so nothing outlives the test.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(REFRESH_SPINNER_TIMEOUT_MS);
    });
  });

  it("names the card by its title through an accessible dialog role", () => {
    // The card holds an action (the Refresh button), which makes it the
    // "dialog" half of `semantics`, not "tooltip".
    const row = renderScene();

    hoverIn(row);
    settle(OPEN_DELAY_MS);

    expect(screen.getByRole("dialog", { name: "A chat" })).toBeTruthy();
  });
});
