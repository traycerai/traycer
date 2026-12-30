import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";

import {
  deleteButtonOf,
  HostStarting,
  landingTab,
  mountDraftSession,
  storedDraftIds,
  typed,
} from "@/components/composer/drafts/__tests__/drafts-list-test-fixtures";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  Analytics,
  AnalyticsEvent,
  type AnalyticsDraftSurface,
} from "@/lib/analytics";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import type {
  DraftInventoryFilter,
  DraftInventoryRow,
  DraftInventoryScope,
} from "@/lib/drafts/draft-inventory";
import {
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  landingDocument,
  listDrafts,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  composerDraftRememberSynced,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import * as coarsePointer from "@/hooks/ui/use-coarse-pointer";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";

type LandingRow = Extract<DraftInventoryRow, { readonly kind: "landing" }>;
type ChatRow = Extract<DraftInventoryRow, { readonly kind: "chat" }>;
type NewChatRow = Extract<DraftInventoryRow, { readonly kind: "new-chat" }>;

function landingRow(
  overrides: Partial<LandingRow> & { readonly id: string },
): LandingRow {
  return {
    kind: "landing",
    preview: "a landing draft",
    content: typed("a landing draft"),
    lastTouchedAt: 1_000,
    open: false,
    foreign: false,
    ownerHostId: null,
    ...overrides,
  };
}

function chatRow(
  overrides: Partial<ChatRow> & { readonly id: string },
): ChatRow {
  return {
    kind: "chat",
    preview: "a chat draft",
    content: typed("a chat draft"),
    lastTouchedAt: 2_000,
    open: false,
    foreign: false,
    chatId: "chat-1",
    epicId: "epic-1",
    ownerHostId: "host-a",
    chatTitle: "Sibling chat",
    epicTitle: "Payments",
    ...overrides,
  };
}

function newChatRow(
  overrides: Partial<NewChatRow> & { readonly id: string },
): NewChatRow {
  return {
    kind: "new-chat",
    preview: "a new agent draft",
    content: typed("a new agent draft"),
    lastTouchedAt: 3_000,
    open: false,
    foreign: false,
    epicId: "epic-2",
    ownerHostId: "host-a",
    epicTitle: "Billing",
    ...overrides,
  };
}

const inventoryMock = vi.hoisted(() => ({
  real: false,
  rows: [] as DraftInventoryRow[],
  calls: [] as Array<{ scope: unknown; filter: unknown }>,
  servingPeerHostId: null as string | null,
}));
vi.mock("@/hooks/drafts/use-draft-inventory", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/drafts/use-draft-inventory")>();
  const useStubbedInventory = () => inventoryMock.rows;
  return {
    useDraftInventory: (
      scope: DraftInventoryScope,
      filter: DraftInventoryFilter,
    ) => {
      inventoryMock.calls.push({ scope, filter });
      const useInventory = inventoryMock.real
        ? actual.useDraftInventory
        : useStubbedInventory;
      return useInventory(scope, filter);
    },
  };
});
vi.mock("@/lib/host/serving-decision", () => ({
  useServingPeerHostId: () => inventoryMock.servingPeerHostId,
}));

// The row actions are exercised directly against real stores/a fake host in
// `lib/drafts/__tests__/draft-inventory-actions.test.ts`; this file is only
// about what rows the dialog lists and which gesture reaches which action.
// Two kinds of case run the real actions: whether a gesture reaches the host is
// the host-starting case's whole claim, against a mirror session, and where the
// focus goes is read from a row that really left.
const actionsMock = vi.hoisted(() => ({
  real: false,
  calls: [] as Array<{ hostId: string | null }>,
  openRow:
    vi.fn<
      (row: DraftInventoryRow, input: string, usedSearch: boolean) => void
    >(),
  copyRow: vi.fn<(row: DraftInventoryRow) => void>(),
  deleteRow: vi.fn<(row: DraftInventoryRow) => void>(),
}));
vi.mock(
  "@/hooks/drafts/use-draft-inventory-actions",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/drafts/use-draft-inventory-actions")
      >();
    return {
      useDraftInventoryActions: (
        hostId: string | null,
        surface: AnalyticsDraftSurface,
      ) => {
        actionsMock.calls.push({ hostId });
        const real = actual.useDraftInventoryActions(hostId, surface);
        return actionsMock.real ? real : actionsMock;
      },
    };
  },
);
// No router is mounted, and nothing here opens a row through the real actions.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
}));
// The real actions ask for a surface client; with none, a delete can only
// reach the host through the mirror session the case mounts.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  vi.spyOn(Analytics.getInstance(), "track").mockImplementation(() => true);
  inventoryMock.real = false;
  inventoryMock.rows = [];
  inventoryMock.calls = [];
  inventoryMock.servingPeerHostId = null;
  actionsMock.real = false;
  actionsMock.calls = [];
  actionsMock.openRow.mockReset();
  actionsMock.copyRow.mockReset();
  actionsMock.deleteRow.mockReset();
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  vi.restoreAllMocks();
});

const noop = () => undefined;

function renderDialog(props: {
  readonly activeEpicId: string | null;
  readonly onClose: () => void;
}) {
  return render(
    <DraftsDialog
      entryPoint="menu"
      hostId="host-a"
      activeEpicId={props.activeEpicId}
      onClose={props.onClose}
    />,
  );
}

function searchBox(): HTMLElement {
  return screen.getByPlaceholderText("Search drafts");
}

function openFilter(): void {
  fireEvent.click(screen.getByRole("button", { name: "Filter drafts" }));
}

function toggle(name: string): void {
  fireEvent.click(screen.getByRole("checkbox", { name }));
}

function optionIds(): Array<string | undefined> {
  return screen
    .queryAllByRole("option")
    .map((option) => option.dataset.draftRowId);
}

function highlightedOptionId(): string | undefined {
  return screen.getByRole("option", { selected: true }).dataset.draftRowId;
}

/**
 * The real inventory and delete over the store, so a deleted row leaves. Each
 * case names its own drafts: a deleted id stays deleted for the whole file.
 */
function renderDialogOfStoredDrafts(ids: ReadonlyArray<string>): void {
  inventoryMock.real = true;
  actionsMock.real = true;
  useLandingDraftStore.setState({
    drafts: ids.map((id, index) =>
      landingTab({ id, lastTouchedAt: 4_000 - index }),
    ),
    activeDraftId: null,
  });
  onTestFinished(() => {
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  });
  renderDialog({ activeEpicId: null, onClose: noop });
}

describe("<DraftsDialog />", () => {
  it.each(["menu", "palette"] as const)(
    "records an empty dialog opened from %s",
    (entryPoint) => {
      const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
      render(
        <DraftsDialog
          entryPoint={entryPoint}
          hostId={null}
          activeEpicId={null}
          onClose={() => undefined}
        />,
      );
      expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftsListOpened, {
        surface: "avatar_menu",
        entry_point: entryPoint,
        draft_count: "0",
      });
    },
  );

  it("reads the landing inventory under `all`, scoped to no active draft", () => {
    renderDialog({ activeEpicId: null, onClose: noop });

    expect(inventoryMock.calls.at(-1)).toEqual({
      scope: { surface: "landing", activeDraftId: null },
      filter: "all",
    });
  });

  it("follows a chat draft as it is typed", () => {
    inventoryMock.real = true;
    mountDraftSession("host-a", []);
    onTestFinished(() => {
      releaseDraftMirrorSession("host-a");
      resetDraftMirrorCoordinatorForTests();
      useComposerDraftStore.setState({ drafts: {} });
    });
    const address = { epicId: "epic-1", chatId: "chat-1" };
    const type = (text: string) => {
      useComposerDraftStore.getState().setSnapshot(address, typed(text), null);
    };
    type("Ask about the");
    // A chat draft is listed once a host this window is connected to owns it.
    const [draft] = Object.values(useComposerDraftStore.getState().drafts);
    if (draft === undefined || draft.draftId === null) {
      throw new Error("expected the chat draft to be saved");
    }
    composerDraftRememberSynced(draft.draftId, 1, draft.generation, {
      ownerHostId: "host-a",
    });
    renderDialog({ activeEpicId: null, onClose: noop });
    expect(screen.getByRole("option").textContent).toContain("Ask about the");

    act(() => {
      type("Ask about the rollout");
    });

    expect(screen.getByRole("option").textContent).toContain(
      "Ask about the rollout",
    );
  });

  it("resolves the row actions against the dialog's own hostId", () => {
    render(
      <DraftsDialog
        entryPoint="menu"
        hostId="host-effective"
        activeEpicId={null}
        onClose={() => undefined}
      />,
    );

    expect(actionsMock.calls.at(-1)).toEqual({ hostId: "host-effective" });
  });

  it("puts focus in the search box on open", () => {
    inventoryMock.rows = [landingRow({ id: "d-1" })];
    renderDialog({ activeEpicId: null, onClose: noop });

    expect(document.activeElement).toBe(searchBox());
  });

  it("lists every kind, each carrying its own source chip", () => {
    inventoryMock.rows = [
      landingRow({ id: "d-landing", preview: "Ship the release notes" }),
      chatRow({ id: "d-chat", preview: "Half-written question" }),
      newChatRow({ id: "d-new-chat", preview: "A fresh agent" }),
    ];
    renderDialog({ activeEpicId: null, onClose: noop });

    expect(optionIds()).toHaveLength(3);
    const listText = document.body.textContent;
    expect(listText).toContain("New task");
    expect(listText).toContain("Payments · Sibling chat");
    expect(listText).toContain("Billing · New bot");
  });

  it("lists a synced Start-page mirror past the local persist cap through the real inventory", async () => {
    inventoryMock.real = true;
    installFreshIndexedDb();
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    onTestFinished(() => {
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      resetDraftMirrorCoordinatorForTests();
    });
    await listDrafts(
      Array.from({ length: 31 }, (_, index) => ({
        ...landingDocument(
          `dialog-synced-start-${index}`,
          1,
          `synced dialog draft ${index}`,
        ),
        lastTouchedAt: index,
      })),
      [],
    );
    renderDialog({ activeEpicId: null, onClose: noop });

    expect(optionIds()).toHaveLength(31);
    const older = screen
      .getAllByRole("option")
      .find((option) => option.dataset.draftRowId === "dialog-synced-start-0");
    expect(older?.textContent).toContain("synced dialog draft 0");
  });

  it("keeps a host-closed Start-page draft in the drafts dialog inventory", () => {
    inventoryMock.real = true;
    useLandingDraftStore.setState({
      drafts: [
        landingTab({
          id: "closed-start-draft",
          content: typed("Saved for later"),
          closed: true,
          adoption: { state: "adopted", hostId: "host-a" },
          ownerHostId: "host-a",
          origin: "own",
        }),
      ],
      activeDraftId: null,
    });
    renderDialog({ activeEpicId: null, onClose: noop });

    expect(optionIds()).toEqual(["closed-start-draft"]);
    expect(screen.getByRole("option").textContent).toContain("Saved for later");
  });

  it("opens the second row with Down then Enter and closes the dialog", () => {
    const first = landingRow({ id: "d-1", preview: "first" });
    const second = landingRow({ id: "d-2", preview: "second" });
    inventoryMock.rows = [first, second];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });

    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
    fireEvent.keyDown(searchBox(), { key: "Enter" });

    expect(actionsMock.openRow).toHaveBeenCalledTimes(1);
    expect(actionsMock.openRow.mock.calls[0]?.[0]).toBe(second);
    expect(actionsMock.openRow.mock.calls[0]?.[1]).toBe("keyboard");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores an Enter that confirms an IME composition", () => {
    inventoryMock.rows = [landingRow({ id: "d-1" })];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });

    fireEvent.keyDown(searchBox(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(searchBox(), { key: "Enter", keyCode: 229 });

    expect(actionsMock.openRow).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Tab then Enter on the filter button opens the popover and opens no draft", async () => {
    inventoryMock.rows = [landingRow({ id: "d-1" })];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });
    const user = userEvent.setup();

    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Filter drafts" }),
    );
    await user.keyboard("{Enter}");

    expect(screen.getByRole("checkbox", { name: "New tasks" })).toBeTruthy();
    expect(actionsMock.openRow).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Tab then Enter on a row's Copy copies it and opens no draft", async () => {
    const row = landingRow({ id: "d-1" });
    inventoryMock.rows = [row];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });
    const user = userEvent.setup();

    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Copy draft" }),
    );
    await user.keyboard("{Enter}");

    expect(actionsMock.copyRow).toHaveBeenCalledTimes(1);
    expect(actionsMock.copyRow.mock.calls[0]?.[0]).toBe(row);
    expect(actionsMock.openRow).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Enter on a row's Delete moves focus to the next highlighted row's Delete, then to the search box", async () => {
    renderDialogOfStoredDrafts(["d-a", "d-b", "d-c"]);
    const user = userEvent.setup();
    act(() => deleteButtonOf("d-b").focus());

    await user.keyboard("{Enter}");

    expect(highlightedOptionId()).toBe("d-c");
    expect(document.activeElement).toBe(deleteButtonOf("d-c"));

    // The last row has none after it, so the one before takes over.
    await user.keyboard("{Enter}");

    expect(highlightedOptionId()).toBe("d-a");
    expect(document.activeElement).toBe(deleteButtonOf("d-a"));

    await user.keyboard("{Enter}");

    expect(optionIds()).toEqual([]);
    expect(document.activeElement).toBe(searchBox());
  });

  it("deletes one draft for an Enter held on a row's Delete", async () => {
    renderDialogOfStoredDrafts(["held-a", "held-b", "held-c"]);
    const user = userEvent.setup();
    act(() => deleteButtonOf("held-a").focus());

    await user.keyboard("{Enter>3/}");

    expect(optionIds()).toEqual(["held-b", "held-c"]);
  });

  it.each([
    { pointer: "mouse", coarse: false },
    { pointer: "finger", coarse: true },
  ])(
    "a $pointer on Delete never focuses the next row's Delete",
    async ({ pointer, coarse }) => {
      vi.spyOn(coarsePointer, "isCoarsePointer").mockReturnValue(coarse);
      renderDialogOfStoredDrafts([`${pointer}-a`, `${pointer}-b`]);
      // The modal marks `body` inert to the pointer.
      const user = userEvent.setup({ pointerEventsCheck: 0 });

      await user.click(deleteButtonOf(`${pointer}-a`));

      expect(highlightedOptionId()).toBe(`${pointer}-b`);
      expect(document.activeElement).not.toBe(deleteButtonOf(`${pointer}-b`));
      // A finger's focus there would raise the phone's keyboard.
      expect(document.activeElement === searchBox()).toBe(!coarse);
    },
  );

  it("moves the highlight by the arrows from a row's button and puts focus in the search box", async () => {
    renderDialogOfStoredDrafts(["arrow-a", "arrow-b"]);
    const user = userEvent.setup();
    act(() => deleteButtonOf("arrow-a").focus());

    await user.keyboard("{ArrowDown}");

    expect(highlightedOptionId()).toBe("arrow-b");
    expect(document.activeElement).toBe(searchBox());

    act(() => deleteButtonOf("arrow-b").focus());
    await user.keyboard("{ArrowUp}");

    expect(highlightedOptionId()).toBe("arrow-a");
    expect(document.activeElement).toBe(searchBox());
  });

  it("filters rows by their text and their source chip, case-insensitively", () => {
    inventoryMock.rows = [
      landingRow({ id: "d-landing", preview: "Ship the release notes" }),
      chatRow({ id: "d-chat", preview: "Half-written question" }),
    ];
    renderDialog({ activeEpicId: null, onClose: noop });

    fireEvent.change(searchBox(), { target: { value: "RELEASE" } });
    expect(optionIds()).toEqual(["d-landing"]);

    fireEvent.change(searchBox(), { target: { value: "payments" } });
    expect(optionIds()).toEqual(["d-chat"]);
  });

  it("reports whether the search box held text when a row is opened, never the text", () => {
    const row = landingRow({ id: "d-1", preview: "Ship the notes" });
    inventoryMock.rows = [row];
    renderDialog({ activeEpicId: null, onClose: noop });

    fireEvent.change(searchBox(), { target: { value: "ship" } });
    fireEvent.keyDown(searchBox(), { key: "Enter" });

    expect(actionsMock.openRow).toHaveBeenCalledWith(row, "keyboard", true);
  });

  it("filters by each checkbox", () => {
    inventoryMock.rows = [
      landingRow({ id: "d-landing", preview: "start draft" }),
      chatRow({ id: "d-here", preview: "here draft", epicId: "epic-1" }),
      chatRow({ id: "d-there", preview: "there draft", epicId: "epic-9" }),
    ];
    renderDialog({ activeEpicId: "epic-1", onClose: noop });
    openFilter();

    toggle("New tasks");
    expect(optionIds()).not.toContain("d-landing");
    expect(optionIds()).toHaveLength(2);
    toggle("New tasks");

    toggle("This task");
    expect(optionIds()).not.toContain("d-here");
    expect(optionIds()).toHaveLength(2);
    toggle("This task");

    toggle("Other tasks");
    expect(optionIds()).not.toContain("d-there");
    expect(optionIds()).toHaveLength(2);
  });

  it("offers `This task` only inside a task", () => {
    renderDialog({ activeEpicId: null, onClose: noop });
    openFilter();

    expect(screen.getByRole("checkbox", { name: "Other tasks" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "New tasks" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "This task" })).toBeNull();
  });

  it("shows `No drafts yet` with none at all", () => {
    renderDialog({ activeEpicId: null, onClose: noop });

    expect(screen.getByText("No drafts yet")).toBeTruthy();
  });

  it("shows `No drafts match` when the search hides everything", () => {
    inventoryMock.rows = [landingRow({ id: "d-1", preview: "Ship the notes" })];
    renderDialog({ activeEpicId: null, onClose: noop });

    fireEvent.change(searchBox(), { target: { value: "zzz" } });

    expect(screen.getByText("No drafts match")).toBeTruthy();
    expect(screen.queryByText("No drafts yet")).toBeNull();
  });

  it("shows `No drafts match` when the filter hides everything", () => {
    inventoryMock.rows = [landingRow({ id: "d-1" })];
    renderDialog({ activeEpicId: null, onClose: noop });
    openFilter();

    toggle("New tasks");

    expect(screen.getByText("No drafts match")).toBeTruthy();
  });

  it("fires drafts_filter_changed once per change, null when the box is not offered", () => {
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    renderDialog({ activeEpicId: null, onClose: noop });
    openFilter();
    trackSpy.mockClear();

    toggle("New tasks");

    expect(trackSpy).toHaveBeenCalledTimes(1);
    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftsFilterChanged, {
      surface: "avatar_menu",
      this_task: null,
      other_tasks: true,
      start_pages: false,
    });
  });

  it("reports `This task` as a boolean inside a task", () => {
    const trackSpy = vi.spyOn(Analytics.getInstance(), "track");
    renderDialog({ activeEpicId: "epic-1", onClose: noop });
    openFilter();
    trackSpy.mockClear();

    toggle("This task");

    expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.DraftsFilterChanged, {
      surface: "avatar_menu",
      this_task: false,
      other_tasks: true,
      start_pages: true,
    });
  });

  it("opens a row by click through the caller's actions and closes the dialog", () => {
    const row = landingRow({ id: "d-landing", preview: "Ship the notes" });
    inventoryMock.rows = [row];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });

    fireEvent.click(screen.getByRole("option"));

    expect(actionsMock.openRow).toHaveBeenCalledWith(row, "pointer", false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("copies a row through the caller's actions without closing the dialog", () => {
    const row = landingRow({ id: "d-landing", preview: "Ship the notes" });
    inventoryMock.rows = [row];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });

    fireEvent.click(screen.getByRole("button", { name: "Copy draft" }));

    expect(actionsMock.copyRow).toHaveBeenCalledWith(row, "keyboard");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("deletes a row through the caller's actions without closing the dialog", () => {
    const row = landingRow({ id: "d-landing", preview: "Ship the notes" });
    inventoryMock.rows = [row];
    const onClose = vi.fn();
    renderDialog({ activeEpicId: null, onClose });

    fireEvent.click(screen.getByRole("button", { name: "Delete draft" }));

    expect(actionsMock.deleteRow).toHaveBeenCalledWith(row, "keyboard");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps foreign landing draft Delete disabled on the pool without blocking Open or Copy", () => {
    const row = landingRow({
      id: "d-foreign",
      foreign: true,
      ownerHostId: "computer-a",
    });
    inventoryMock.rows = [row];
    inventoryMock.servingPeerHostId = POOL_HOST_ID;
    render(
      <DraftsDialog
        entryPoint="menu"
        hostId={null}
        activeEpicId={null}
        onClose={noop}
      />,
    );

    const remove = screen.getByRole("button", { name: "Delete draft" });
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(remove);
    expect(actionsMock.deleteRow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Copy draft" }));
    expect(actionsMock.copyRow).toHaveBeenCalledWith(row, "keyboard");
    fireEvent.click(screen.getByRole("option"));
    expect(actionsMock.openRow).toHaveBeenCalledWith(row, "pointer", false);
  });

  it("re-enables foreign landing draft Delete when a computer addresses the retract", () => {
    const row = landingRow({
      id: "d-foreign",
      foreign: true,
      ownerHostId: "computer-a",
    });
    inventoryMock.rows = [row];
    inventoryMock.servingPeerHostId = POOL_HOST_ID;
    render(
      <DraftsDialog
        entryPoint="menu"
        hostId="computer-a"
        activeEpicId={null}
        onClose={noop}
      />,
    );

    const remove = screen.getByRole("button", { name: "Delete draft" });
    expect(remove.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(remove);
    expect(actionsMock.deleteRow).toHaveBeenCalledTimes(1);
    expect(actionsMock.deleteRow).toHaveBeenCalledWith(row, "keyboard");
  });

  it("keeps local landing draft Delete enabled on the pool", () => {
    const row = landingRow({ id: "d-local" });
    inventoryMock.rows = [row];
    inventoryMock.servingPeerHostId = POOL_HOST_ID;
    render(
      <DraftsDialog
        entryPoint="menu"
        hostId={null}
        activeEpicId={null}
        onClose={noop}
      />,
    );

    const remove = screen.getByRole("button", { name: "Delete draft" });
    expect(remove.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(remove);
    expect(actionsMock.deleteRow).toHaveBeenCalledTimes(1);
  });

  // Cmd+S stacks the dialog above an open new-agent modal,
  // and opening a chat used to close only the dialog - leaving the modal
  // covering the chat it just opened.
  it("closes an active new-conversation request before the row's open action runs", () => {
    useNewConversationModalOpenStore.getState().open({
      epicId: "epic-1",
      tabId: "tab-1",
      placement: null,
      parentId: null,
      hostId: null,
    });
    const row = chatRow({ id: "d-chat", preview: "Half-written question" });
    inventoryMock.rows = [row];
    let requestWhenOpenRowRan: unknown = "not called";
    actionsMock.openRow.mockImplementationOnce(() => {
      requestWhenOpenRowRan =
        useNewConversationModalOpenStore.getState().request;
    });
    renderDialog({ activeEpicId: null, onClose: noop });

    fireEvent.click(screen.getByRole("option"));

    expect(requestWhenOpenRowRan).toBeNull();
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
  });

  it("holds back deleting a host-held draft until this machine's host is ready", async () => {
    actionsMock.real = true;
    // A real delete sweeps the draft's images.
    installFreshIndexedDb();
    const hostDeletes: string[] = [];
    mountDraftSession("host-a", hostDeletes);
    onTestFinished(() => {
      releaseDraftMirrorSession("host-a");
      resetDraftMirrorCoordinatorForTests();
      resetLandingDraftRetirementsForTests();
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    });
    useLandingDraftStore.setState({
      drafts: [
        landingTab({
          id: "d-owned",
          adoption: { state: "adopted", hostId: "host-a" },
          ownerHostId: "host-a",
          origin: "own",
        }),
        landingTab({
          id: "d-foreign",
          adoption: { state: "adopted", hostId: "host-elsewhere" },
          ownerHostId: "host-elsewhere",
          origin: "replica",
        }),
        landingTab({ id: "d-local" }),
      ],
      activeDraftId: null,
    });
    inventoryMock.rows = [
      landingRow({ id: "d-owned", ownerHostId: "host-a" }),
      landingRow({
        id: "d-foreign",
        ownerHostId: "host-elsewhere",
        foreign: true,
      }),
      landingRow({ id: "d-local" }),
    ];
    // The modal marks `body` inert to the pointer, which unhovering lands on.
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onClose = vi.fn();
    const dialog = (starting: boolean) => (
      <HostStarting starting={starting}>
        <DraftsDialog
          entryPoint="menu"
          hostId="host-a"
          activeEpicId={null}
          onClose={onClose}
        />
      </HostStarting>
    );
    const view = render(dialog(true));

    for (const id of ["d-owned", "d-foreign"]) {
      const button = deleteButtonOf(id);
      expect(button.getAttribute("aria-disabled")).toBe("true");
      await user.hover(button);
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        HOST_PROGRESS_IDLE_HEADING,
      );
      await user.click(button);
      await user.unhover(button);
    }
    expect(storedDraftIds()).toEqual(["d-owned", "d-foreign", "d-local"]);

    await user.click(deleteButtonOf("d-local"));
    expect(storedDraftIds()).toEqual(["d-owned", "d-foreign"]);

    view.rerender(dialog(false));
    const enabled = deleteButtonOf("d-owned");
    expect(enabled.getAttribute("aria-disabled")).toBe("false");
    await user.click(enabled);

    expect(storedDraftIds()).toEqual(["d-foreign"]);
    // Exact: nothing pressed while the host was starting was queued for it.
    await vi.waitFor(() => expect(hostDeletes).toEqual(["d-owned"]));
    expect(onClose).not.toHaveBeenCalled();
  });
});
