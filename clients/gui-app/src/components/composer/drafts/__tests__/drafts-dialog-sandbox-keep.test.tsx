import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { Analytics } from "@/lib/analytics";
import {
  created,
  deferredCreateHarness,
  PERSONAL_NEW,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";

const inventory = vi.hoisted(() => ({ rows: [] as DraftInventoryRow[] }));
const navigate = vi.hoisted(() => vi.fn());
const activation = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/hooks/drafts/use-draft-inventory", () => ({
  useDraftInventory: () => inventory.rows,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));
vi.mock("@/lib/tab-navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tab-navigation")>()),
  activateTabIntent: activation,
}));

function landingRow(
  id: string,
): Extract<DraftInventoryRow, { kind: "landing" }> {
  const content: JsonContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
  };
  return {
    kind: "landing",
    id,
    preview: id,
    content,
    lastTouchedAt: Date.now(),
    open: false,
    foreign: false,
    ownerHostId: null,
  };
}

beforeEach(() => {
  vi.spyOn(Analytics.getInstance(), "track").mockImplementation(() => true);
  inventory.rows = [];
  navigate.mockReset();
  activation.mockClear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  cleanup();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useStagedSandboxStore.setState({ bySurface: {} });
  useNewConversationModalOpenStore.getState().close();
  useSurfaceHostSelectionStore.setState({ selections: {} });
  vi.restoreAllMocks();
});

describe("Drafts inventory opening a start-page row", () => {
  it("keeps the modal's create when opening a start-page draft dismisses it", async () => {
    const draftId = "inventory-pending-create";
    inventory.rows = [landingRow(draftId)];
    const drafts = useLandingDraftStore.getState();
    drafts.createDraftWithId(draftId, null);
    drafts.setDraftContent(
      draftId,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: draftId }] },
        ],
      },
      null,
    );
    drafts.closeDraft(draftId);

    const epicId = "inventory-modal-task";
    const tabId = "inventory-modal-tab";
    const surfaceKey = newConversationSurfaceKey(epicId);
    useNewConversationModalOpenStore.getState().open({
      epicId,
      tabId,
      placement: null,
      parentId: null,
      hostId: null,
    });
    const pending = deferredCreateHarness(Date.now(), "awake");
    const destroy = vi
      .spyOn(pending.auth, "destroySandbox")
      .mockResolvedValue({ kind: "ok", settled: false });
    const { runStagedSandbox } = await vi.importActual<
      typeof import("@/lib/sandboxes/staged-sandbox-run")
    >("@/lib/sandboxes/staged-sandbox-run");
    const stage = useStagedSandboxStore.getState();
    stage.stage(surfaceKey, PERSONAL_NEW);
    stage.report(surfaceKey, { ownerId: tabId });
    const running = runStagedSandbox(
      surfaceKey,
      false,
      { taskId: epicId, resume: false },
      pending.deps,
    );
    await pending.createDispatched;
    const requestId = pending.auth.requests[0]?.clientRequestId;
    expect(requestId).toEqual(expect.any(String));

    render(
      <DraftsDialog
        entryPoint="menu"
        hostId={null}
        activeEpicId={null}
        onClose={() => undefined}
      />,
    );
    const search = screen.getByPlaceholderText("Search drafts");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });

    await waitFor(() => {
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find((draft) => draft.id === draftId)?.closed,
      ).toBe(false);
    });
    expect(activation).toHaveBeenCalledTimes(1);
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    expect(readStagedSandbox(surfaceKey)?.clientRequestId).toBe(requestId);

    pending.resolveCreate(created);
    await running;

    expect(destroy).not.toHaveBeenCalled();
    expect(useSurfaceHostSelectionStore.getState().selections[surfaceKey]).toBe(
      created.accepted.hostId,
    );
  });
});
