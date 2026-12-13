import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));

const toastFn = vi.hoisted(() =>
  Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
);
vi.mock("sonner", () => ({ toast: toastFn }));

function words(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function reset(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftRetirementsForTests();
  window.localStorage.clear();
}

beforeEach(() => {
  reset();
  toastFn.mockClear();
});
afterEach(reset);

it("Delete during the debounce, then the toast's Undo, keeps the final words", () => {
  const id = useLandingDraftStore.getState().createDraft(null);
  useLandingDraftStore.getState().setDraftContent(id, words("first"), null);
  const runtime = draftRuntimeRegistry.getOrHydrate(id);
  if (runtime === null) throw new Error("expected a runtime");
  runtime.setSnapshot(words("first and final"), null);
  const row: DraftInventoryRow = {
    kind: "landing",
    id,
    preview: "first",
    content: words("first"),
    lastTouchedAt: Date.now(),
    open: false,
    foreign: false,
    ownerHostId: null,
  };
  const { result } = renderHook(() =>
    useDraftInventoryActions(null, "start_page"),
  );

  act(() => {
    result.current.deleteRow(row, "pointer");
  });
  const lastToast = toastFn.mock.calls.at(-1) as
    | [string, { action?: { onClick?: () => void } }]
    | undefined;
  const onUndo = lastToast?.[1].action?.onClick;
  expect(onUndo).toBeDefined();
  act(() => {
    onUndo?.();
  });

  expect(useLandingDraftStore.getState().drafts.at(0)?.content).toEqual(
    words("first and final"),
  );
});

it("Delete while an upload is held shows that the draft is still saving and removes nothing", () => {
  const id = useLandingDraftStore.getState().createDraft(null);
  useLandingDraftStore.getState().setDraftContent(id, words("first"), null);
  const release = draftRuntimeRegistry.getOrHydrate(id)?.beginWork();
  const row: DraftInventoryRow = {
    kind: "landing",
    id,
    preview: "first",
    content: words("first"),
    lastTouchedAt: Date.now(),
    open: false,
    foreign: false,
    ownerHostId: null,
  };
  const { result } = renderHook(() =>
    useDraftInventoryActions(null, "start_page"),
  );

  act(() => {
    result.current.deleteRow(row, "pointer");
  });

  expect(toastFn).toHaveBeenCalledWith(
    "This draft is still saving. Delete it once it's done.",
  );
  expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  release?.();
});
