import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { toast, type ToastT } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  setLandingDraftDesktopProjectionBridge,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));

function signedIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

afterEach(() => {
  cleanup();
  toast.dismiss();
  setLandingDraftDesktopProjectionBridge(null);
  useAuthStore.getState().setSignedOut();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("finishes a landing draft undo offer once when the account changes", async () => {
  vi.useFakeTimers();
  signedIn("user-a");
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  const content = { type: "doc", content: [{ type: "paragraph" }] };
  useLandingDraftStore.getState().installLandingDraft({
    id: "draft-a",
    content,
    selection: null,
    lastTouchedAt: Date.now(),
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
  vi.spyOn(
    preferenceStorage,
    "accountPreferencesServedByMainProcess",
  ).mockReturnValue(true);
  const update = vi.fn((_patch: DesktopPerWindowStatePatch) =>
    Promise.resolve(),
  );
  setLandingDraftDesktopProjectionBridge({
    update,
    flush: () => Promise.resolve(),
    dispose: () => {},
  });
  const row: DraftInventoryRow = {
    kind: "landing",
    id: "draft-a",
    preview: "a draft",
    content,
    lastTouchedAt: Date.now(),
    open: false,
    foreign: false,
    ownerHostId: null,
  };
  render(<Toaster />);
  const { result } = renderHook(() =>
    useDraftInventoryActions(null, "start_page"),
  );
  act(() => result.current.deleteRow(row, "pointer"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText("Deleted")).toBeTruthy();
  const edits = () =>
    update.mock.calls.flatMap(([patch]) => patch.landingLineageEdits ?? []);
  const offered = edits().find((edit) => edit.kind === "offer-undo");
  expect(offered).toBeDefined();
  const shown = toast
    .getToasts()
    .find(
      (entry): entry is ToastT =>
        !("dismiss" in entry) && entry.title === "Deleted",
    );
  if (shown === undefined) throw new Error("Undo toast missing");
  act(() => signedIn("user-b"));
  const finishes = () => edits().filter((edit) => edit.kind === "finish-undo");
  expect(finishes()).toEqual([{ ...offered, kind: "finish-undo" }]);
  act(() => {
    shown.onDismiss?.(shown);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(7000);
  });
  act(() => signedIn("user-c"));
  expect(finishes()).toEqual([{ ...offered, kind: "finish-undo" }]);
});
