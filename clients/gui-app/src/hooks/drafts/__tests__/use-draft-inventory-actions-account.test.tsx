import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast, Toaster } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";

import { useDraftInventoryActions } from "@/hooks/drafts/use-draft-inventory-actions";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  ACCOUNT_B,
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import {
  dismissRetainedDraftToasts,
  resetRetainedDraftToastsForTests,
} from "@/lib/toast/retained-draft-toasts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

const surface = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));
// The surface's client is a real one; only its lookup is replaced.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => surface.client,
}));
vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));

const DRAFT_ID = "d-account-undo";
const CONTENT = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "a landing draft" }] },
  ],
};

/** Deletes a landing draft, as A, from a list drawing the real toasts. */
async function deleteWithUndoOffered(): Promise<AccountHost> {
  const host = createAccountHost({
    "drafts.delete": () => ({ ok: true, deleted: true }),
  });
  surface.client = host.client;
  useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: CONTENT,
    selection: null,
    lastTouchedAt: Date.now() - 1_000,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
  const row: DraftInventoryRow = {
    kind: "landing",
    id: DRAFT_ID,
    preview: "a landing draft",
    content: CONTENT,
    lastTouchedAt: Date.now() - 1_000,
    open: false,
    foreign: false,
    ownerHostId: null,
  };
  render(<Toaster />);
  const view = renderHook(() =>
    useDraftInventoryActions(host.hostId, "start_page"),
  );
  act(() => {
    view.result.current.deleteRow(row, "pointer");
  });
  await screen.findByRole("button", { name: "Undo" });
  return host;
}

/** Undo restores under a fresh id, so any draft in the list is a restore. */
function draftTexts(): unknown[] {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.content);
}

beforeEach(() => {
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  resetLandingDraftRetirementsForTests();
  resetRetainedDraftToastsForTests();
});

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  cleanup();
  surface.client = null;
  useAuthStore.getState().setSignedOut();
});

describe("the deleted draft's Undo across an account change", () => {
  it("closes at the identity boundary and leaves the draft deleted", async () => {
    const host = await deleteWithUndoOffered();

    act(() => {
      host.signIn(ACCOUNT_B);
      // The sign-in bridge's call at an identity transition.
      dismissRetainedDraftToasts();
    });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    });
    expect(draftTexts()).toEqual([]);
  });

  it("restores nothing and raises no toast when clicked after the account changed", async () => {
    const host = await deleteWithUndoOffered();
    const before = toast.getHistory().length;

    act(() => {
      host.signIn(ACCOUNT_B);
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    expect(draftTexts()).toEqual([]);
    expect(toast.getHistory()).toHaveLength(before);
  });
});
