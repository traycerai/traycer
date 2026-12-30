import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast, type ToastT } from "sonner";
import { Toaster } from "@/components/ui/sonner";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as preferenceStorage from "@/lib/persist/preference-storage";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { applyLandingDraftLineageEdits } from "@traycer-clients/shared/landing-draft-lineage";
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

const DRAFT_ID = "draft-a";
const CONTENT = { type: "doc", content: [{ type: "paragraph" }] };
let main: DesktopStateTestMain | null = null;
let retireOutstandingUndoOffer: (() => void) | null = null;

function signedIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function offerLandingUndo() {
  signedIn("user-a");
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: CONTENT,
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
    id: DRAFT_ID,
    preview: "a draft",
    content: CONTENT,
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
  const edits = () =>
    update.mock.calls.flatMap(([patch]) => patch.landingLineageEdits ?? []);
  const offered = edits().find((edit) => edit.kind === "offer-undo");
  if (offered === undefined || !("undoOfferId" in offered))
    throw new Error("Undo offer missing");
  const offerEdits = () =>
    edits().filter(
      (edit) =>
        "undoOfferId" in edit && edit.undoOfferId === offered.undoOfferId,
    );
  retireOutstandingUndoOffer = () => {
    if (
      offerEdits().some(
        (edit) => edit.kind === "link" || edit.kind === "finish-undo",
      )
    )
      return;

    act(() => signedIn(`undo-cleanup-${offered.undoOfferId}`));
    expect(offerEdits()).toEqual([
      offered,
      { ...offered, kind: "finish-undo" },
    ]);
  };
  const shown = toast
    .getToasts()
    .find(
      (entry): entry is ToastT =>
        !("dismiss" in entry) && entry.title === "Deleted",
    );
  if (shown === undefined) throw new Error("Undo toast missing");
  return { edits, offered, shown };
}

beforeEach(async () => {
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  const testMain = await DesktopStateTestMain.create();
  main = testMain;
  await preferenceStorage.openDesktopPreferences(testMain.bridge);
});

afterEach(async () => {
  try {
    retireOutstandingUndoOffer?.();
  } finally {
    retireOutstandingUndoOffer = null;
    cleanup();
    toast.dismiss();
    setLandingDraftDesktopProjectionBridge(null);
    useAuthStore.getState().setSignedOut();
    vi.restoreAllMocks();
    vi.useRealTimers();
    await main?.close();
    main = null;
  }
});

it("retires an abandoned Undo offer before the next projection recorder", () => {
  const { edits, offered } = offerLandingUndo();
  const offerEdits = () =>
    edits().filter(
      (edit) =>
        "undoOfferId" in edit && edit.undoOfferId === offered.undoOfferId,
    );
  expect(offerEdits()).toEqual([offered]);

  if (retireOutstandingUndoOffer === null)
    throw new Error("Undo offer cleanup was not installed");
  retireOutstandingUndoOffer();
  expect(offerEdits()).toEqual([offered, { ...offered, kind: "finish-undo" }]);

  const nextUpdate = vi.fn((_patch: DesktopPerWindowStatePatch) =>
    Promise.resolve(),
  );
  setLandingDraftDesktopProjectionBridge({
    update: nextUpdate,
    flush: () => Promise.resolve(),
    dispose: () => {},
  });
  act(() => signedIn("user-after-cleanup"));
  expect(
    nextUpdate.mock.calls.flatMap(([patch]) => patch.landingLineageEdits ?? []),
  ).toEqual([]);
});

it("finishes a landing draft undo offer once when the account changes", async () => {
  vi.useFakeTimers();
  const { edits, offered, shown } = offerLandingUndo();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText("Deleted")).toBeTruthy();
  act(() => signedIn("user-b"));
  const finishes = () => edits().filter((edit) => edit.kind === "finish-undo");
  expect(finishes()).toEqual([{ ...offered, kind: "finish-undo" }]);
  // Landing in user-b's lineage, A's finish names no offer there: no entry.
  expect(applyLandingDraftLineageEdits({}, finishes())).toEqual({});
  expect(toast.getToasts().map((entry) => entry.id)).not.toContain(shown.id);
  expect(screen.queryByText("Deleted")).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(7000);
  });
  act(() => signedIn("user-c"));
  expect(finishes()).toEqual([{ ...offered, kind: "finish-undo" }]);
});

it("releases expiry after a successful Undo", async () => {
  const { edits, offered } = offerLandingUndo();

  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

  await waitFor(() => {
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });
  expect(edits()).toContainEqual(
    expect.objectContaining({ kind: "link", predecessor: DRAFT_ID }),
  );
  act(() => signedIn("user-b"));
  expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([]);
  expect(edits()).toContainEqual(offered);
});

it("expires a skipped Undo once and releases its account listener", async () => {
  const { edits, offered } = offerLandingUndo();
  await act(async () => {
    const result = await preferenceStorage.requestDesktopClear();
    if (result === null) throw new Error("desktop clear is unavailable");
    preferenceStorage.applyDesktopClear(result);
  });

  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));

  await screen.findByText("Undo skipped. You typed something new here.");
  expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([
    { ...offered, kind: "finish-undo" },
  ]);
  act(() => signedIn("user-b"));
  expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([
    { ...offered, kind: "finish-undo" },
  ]);
});

it("expires when the Undo notice is dismissed", async () => {
  const { edits, offered, shown } = offerLandingUndo();

  act(() => {
    toast.dismiss(shown.id);
  });

  await waitFor(() => {
    expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([
      { ...offered, kind: "finish-undo" },
    ]);
  });
  act(() => signedIn("user-b"));
  expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([
    { ...offered, kind: "finish-undo" },
  ]);
});

it("expires when the Undo notice times out", async () => {
  vi.useFakeTimers();
  const { edits, offered } = offerLandingUndo();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(7000);
  });

  expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([
    { ...offered, kind: "finish-undo" },
  ]);
  act(() => signedIn("user-b"));
  expect(edits().filter((edit) => edit.kind === "finish-undo")).toEqual([
    { ...offered, kind: "finish-undo" },
  ]);
});
