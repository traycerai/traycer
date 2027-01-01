import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  HostStarting,
  typed,
} from "@/components/composer/drafts/__tests__/drafts-list-test-fixtures";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { Analytics } from "@/lib/analytics";
import { PressLegs } from "@/hooks/use-write-press";
import type { PoolDraftSavePress } from "@/hooks/drafts/use-pool-drafts";
import {
  useAuthStore,
  type AuthContextMetadata,
} from "@/stores/auth/auth-store";
import {
  composerDocument,
  landingDocument,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import {
  noteDraftCovered,
  type CoveredDraftState,
} from "@/lib/drafts/covered-drafts";
import { savePoolDraft } from "@/lib/drafts/pool-drafts";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { DRAFT_UPSERT_DEBOUNCE_MS } from "@/lib/drafts/draft-mirror-timing";
import type {
  PoolDraft,
  PoolDraftRow,
  PoolDraftSaveResult,
} from "@/lib/drafts/pool-drafts";

const OWNER = "host-owner";

const seams = vi.hoisted(() => ({
  rows: [] as DraftInventoryRow[],
  editable: false,
  listeners: new Set<() => void>(),
  save: vi.fn(),
  capture: vi.fn(),
  refresh: vi.fn(),
  remove: vi.fn(),
  servingPeerHostId: null as string | null,
}));
function setEditable(next: boolean): void {
  seams.editable = next;
  for (const listener of seams.listeners) listener();
}
vi.mock("@/hooks/drafts/use-draft-inventory", () => ({
  useDraftInventory: () => seams.rows,
}));
vi.mock("@/lib/host/serving-decision", () => ({
  useServingPeerHostId: () => seams.servingPeerHostId,
}));
vi.mock("@/hooks/drafts/use-pool-drafts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/drafts/use-pool-drafts")>()),
  useSavePoolDraft: () => ({
    capture: seams.capture,
    mutateAsync: seams.save,
    refresh: seams.refresh,
  }),
  useDeletePoolDraft: () => ({ mutateAsync: seams.remove }),
  usePoolDraftEditableHere: () =>
    useSyncExternalStore(
      (listener) => {
        seams.listeners.add(listener);
        return () => seams.listeners.delete(listener);
      },
      () => seams.editable,
    ),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => undefined,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

interface SaveInput {
  readonly draft: PoolDraft;
  readonly content: JsonContent;
  readonly openedOn: CoveredDraftState | null;
  readonly press: PoolDraftSavePress;
}
const save = seams.save as Mock<
  (input: SaveInput) => Promise<PoolDraftSaveResult>
>;
const capture = seams.capture as Mock<() => PoolDraftSavePress>;
const refresh = seams.refresh as Mock<() => void>;

function poolDraft(): PoolDraft {
  const draft = composerDocument("pool-1", 1, {
    epicId: "epic-1",
    chatId: "chat-1",
  });
  if (draft.kind !== "chat-composer") throw new Error("fixture kind");
  return draft;
}

function poolRow(): PoolDraftRow {
  return {
    kind: "chat",
    id: "pool-1",
    preview: "offline chat draft",
    content: typed("offline chat draft"),
    lastTouchedAt: 2_000,
    open: false,
    foreign: true,
    chatId: "chat-1",
    epicId: "epic-1",
    ownerHostId: OWNER,
    chatTitle: "Sibling chat",
    epicTitle: "Payments",
    poolDraft: poolDraft(),
  };
}

function ordinaryRow(): DraftInventoryRow {
  return { ...poolRow(), id: "live-1", poolDraft: undefined };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: Error) => void = () => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function textOf(content: JsonContent): string {
  return JSON.stringify(content);
}

const savedTexts = (): string[] =>
  save.mock.calls.map(([input]) => textOf(input.content));

let user: UserEvent;
let onClose: Mock<() => void>;
let openedRow: PoolDraftRow;
let startingAuth: AuthContextMetadata | null;

async function openRowDetail(): Promise<void> {
  onClose = vi.fn();
  render(
    <DraftsDialog
      entryPoint="menu"
      hostId="host-a"
      activeEpicId={null}
      onClose={onClose}
    />,
  );
  await user.click(screen.getByRole("option"));
}

const editor = (): HTMLElement =>
  screen.getByRole("textbox", { name: "Draft" });

async function typeMore(text: string): Promise<void> {
  await user.click(editor());
  await user.keyboard(text);
}

async function pastDebounce(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(DRAFT_UPSERT_DEBOUNCE_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  vi.spyOn(Analytics.getInstance(), "track").mockImplementation(() => true);
  openedRow = poolRow();
  seams.rows = [openedRow];
  seams.listeners.clear();
  seams.servingPeerHostId = null;
  seams.remove.mockReset().mockResolvedValue(true);
  seams.editable = true;
  save.mockReset();
  save.mockResolvedValue("saved");
  capture.mockReset();
  capture.mockImplementation(() => ({
    viewer: "viewer",
    write: {
      signIn: null,
      notice: { shows: () => false, hold: () => undefined },
      legs: new PressLegs(),
    },
  }));
  refresh.mockReset();
  startingAuth = useAuthStore.getState().contextMetadata;
  useAuthStore.setState({
    contextMetadata: { userId: "viewer", username: "viewer" },
  });
});

afterEach(() => {
  cleanup();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  window.localStorage.clear();
  useAuthStore.setState({ contextMetadata: startingAuth });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Drafts dialog: a pool draft opened in place", () => {
  it("shows the detail inside the dialog, without Send or the close button", async () => {
    await openRowDetail();

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Back to drafts" })).toBeTruthy();
    expect(document.body.textContent).toContain("Payments · Sibling chat");
    expect(editor().textContent).toContain("offline chat draft");
    expect(screen.getByRole("button", { name: "Copy draft" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /close/i })).toBeNull();
  });

  it("still closes the dialog when a non-pool row is opened", async () => {
    seams.rows = [ordinaryRow()];
    await openRowDetail();

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("returns to the list on Back, and on Escape without closing the dialog", async () => {
    await openRowDetail();
    await user.click(screen.getByRole("button", { name: "Back to drafts" }));
    expect(screen.getByPlaceholderText("Search drafts")).toBeTruthy();

    await user.click(screen.getByRole("option"));
    await user.keyboard("{Escape}");
    expect(screen.getByPlaceholderText("Search drafts")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes the dialog on Escape in the list", async () => {
    await openRowDetail();
    await user.click(screen.getByRole("button", { name: "Back to drafts" }));
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Drafts dialog: editing a pool draft", () => {
  it("saves the latest text once after the debounce", async () => {
    await openRowDetail();
    await typeMore(" more");
    await pastDebounce();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0].draft).toBe(openedRow.poolDraft);
    expect(savedTexts()[0]).toContain("offline chat draft more");
  });

  it("sends a change made during a save after it resolves, last text winning", async () => {
    const first = deferred<PoolDraftSaveResult>();
    save.mockReturnValueOnce(first.promise);
    await openRowDetail();
    await typeMore("A");
    await pastDebounce();
    expect(save).toHaveBeenCalledTimes(1);

    await user.keyboard("B");
    await user.keyboard("C");
    await pastDebounce();
    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve("saved");
      await first.promise;
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(savedTexts()[1]).toContain("offline chat draftABC");
  });

  it.each(["Back", "Escape", "unmount"] as const)(
    "sends a pending change at once when leaving by %s",
    async (how) => {
      await openRowDetail();
      await typeMore("!");

      if (how === "Back") {
        await user.click(
          screen.getByRole("button", { name: "Back to drafts" }),
        );
      } else if (how === "Escape") {
        await user.keyboard("{Escape}");
      } else {
        cleanup();
      }

      expect(save).toHaveBeenCalledTimes(1);
      expect(savedTexts()[0]).toContain("offline chat draft!");
    },
  );

  it.each(["update-required", "gone"] as const)(
    "turns read-only and stops saving after a save answered %s",
    async (answer) => {
      save.mockResolvedValueOnce(answer);
      await openRowDetail();
      await typeMore("x");
      await pastDebounce();
      expect(save).toHaveBeenCalledTimes(1);

      expect(editor().getAttribute("contenteditable")).toBe("false");
      await user.click(editor());
      await user.keyboard("yz");
      await pastDebounce();
      expect(save).toHaveBeenCalledTimes(1);
      expect(editor().textContent).toBe("offline chat draftx");
    },
  );
});

describe("Drafts dialog: a pool draft whose computer does not hand edits back", () => {
  it("is read-only with Copy only, and sends no save", async () => {
    seams.editable = false;
    await openRowDetail();

    expect(editor().getAttribute("contenteditable")).toBe("false");
    await user.click(editor());
    await user.keyboard("typed");
    await pastDebounce();
    await user.click(screen.getByRole("button", { name: "Back to drafts" }));
    expect(save).not.toHaveBeenCalled();
  });

  it("shows no explanatory sentence", async () => {
    seams.editable = false;
    await openRowDetail();

    expect(screen.queryByText(/update|older|version|read.?only/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Copy draft" })).toBeTruthy();
  });

  it("becomes editable, and saves typing, when the head read turns it true", async () => {
    seams.editable = false;
    await openRowDetail();
    expect(editor().getAttribute("contenteditable")).toBe("false");

    act(() => setEditable(true));
    expect(editor().getAttribute("contenteditable")).toBe("true");
    await typeMore("!");
    await pastDebounce();

    expect(save).toHaveBeenCalledTimes(1);
    expect(savedTexts()[0]).toContain("offline chat draft!");
  });
});

describe("Drafts dialog: copying a pool draft", () => {
  let writeText: Mock<(text: string) => Promise<void>>;
  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
  });

  it("copies the current edited text", async () => {
    await openRowDetail();
    await typeMore(" edited");
    await user.click(screen.getByRole("button", { name: "Copy draft" }));

    expect(writeText).toHaveBeenCalledWith("offline chat draft edited");
  });

  it("copies after a refused save made the text read-only", async () => {
    save.mockResolvedValueOnce("update-required");
    await openRowDetail();
    await typeMore("!");
    await pastDebounce();
    await user.click(screen.getByRole("button", { name: "Copy draft" }));

    expect(writeText).toHaveBeenCalledWith("offline chat draft!");
  });
});

describe("Drafts dialog: a New task draft served by Traycer cloud", () => {
  function landingPoolRow(): DraftInventoryRow {
    return {
      kind: "landing",
      id: "pool-landing",
      preview: "offline new task",
      content: typed("offline new task"),
      lastTouchedAt: 1_000,
      open: false,
      foreign: true,
      ownerHostId: OWNER,
      poolDraft: landingDocument("pool-landing", 1, "offline new task"),
    };
  }

  function landingOwnedRow(): DraftInventoryRow {
    return { ...landingPoolRow(), id: "owned-landing", poolDraft: undefined };
  }

  const deleteButton = (): HTMLElement =>
    screen.getByRole("button", { name: "Delete draft" });

  function renderOnPool(starting: boolean): void {
    onClose = vi.fn();
    render(
      <HostStarting starting={starting}>
        <DraftsDialog
          entryPoint="menu"
          hostId={null}
          activeEpicId={null}
          onClose={onClose}
        />
      </HostStarting>,
    );
  }

  it("deletes through the pool on the pool with no host", async () => {
    seams.rows = [landingPoolRow()];
    seams.servingPeerHostId = POOL_HOST_ID;
    renderOnPool(false);

    expect(deleteButton().getAttribute("aria-disabled")).toBe("false");
    await user.click(deleteButton());
    expect(seams.remove).toHaveBeenCalledTimes(1);
    expect(seams.remove.mock.calls[0]?.[0]).toMatchObject({
      draftId: "pool-landing",
    });
  });

  it("deletes through the pool while the host is starting", async () => {
    seams.rows = [landingPoolRow()];
    renderOnPool(true);

    expect(deleteButton().getAttribute("aria-disabled")).toBe("false");
    await user.click(deleteButton());
    expect(seams.remove).toHaveBeenCalledTimes(1);
  });

  it("keeps a computer's own New task draft undeletable on the pool with no host", async () => {
    seams.rows = [landingOwnedRow()];
    seams.servingPeerHostId = POOL_HOST_ID;
    renderOnPool(false);

    expect(deleteButton().getAttribute("aria-disabled")).toBe("true");
    await user.click(deleteButton());
    expect(seams.remove).not.toHaveBeenCalled();
  });

  /** Another tab shows the cloud's text over this browser's own draft. */
  function coverInAnotherTab(): void {
    noteDraftCovered({
      ...landingDocument("pool-landing", 0, "offline new task"),
      ownerHostId: OWNER,
    });
  }

  it("is read-only while the cloud's text covers a draft of this browser", async () => {
    seams.rows = [landingPoolRow()];
    coverInAnotherTab();
    await openRowDetail();

    expect(editor().getAttribute("contenteditable")).toBe("false");
    expect(screen.getByRole("button", { name: "Copy draft" })).toBeTruthy();
  });

  /** Saves as the hook does, through the pool client's `request`. */
  function savesThrough(request: Mock): void {
    save.mockImplementation(async ({ content, openedOn }) => {
      const saved = await savePoolDraft(
        { requestAsVersion: request } as never,
        {
          ...landingDocument("pool-landing", 1, "offline new task"),
          ownerHostId: OWNER,
        },
        content,
        openedOn,
      );
      return typeof saved === "string" ? saved : "saved";
    });
  }

  it.each([
    { left: "stays open", leaves: false },
    { left: "is left at once", leaves: true },
  ])(
    "keeps typing as a draft of its own when another tab covers the draft before it is saved, and the editor $left",
    async ({ leaves }) => {
      const request = vi.fn();
      const poolDraftOf = landingDocument(
        "pool-landing",
        1,
        "offline new task",
      );
      save.mockImplementation(async ({ content, openedOn }) => {
        const saved = await savePoolDraft(
          { requestAsVersion: request } as never,
          { ...poolDraftOf, ownerHostId: OWNER },
          content,
          openedOn,
        );
        return typeof saved === "string" ? saved : "saved";
      });
      seams.rows = [landingPoolRow()];
      await openRowDetail();
      await typeMore(" and more");
      coverInAnotherTab();

      if (leaves)
        await user.click(
          screen.getByRole("button", { name: "Back to drafts" }),
        );
      await pastDebounce();

      expect(request).not.toHaveBeenCalled();
      expect(useLandingDraftStore.getState().drafts).toMatchObject([
        {
          content: typed("offline new task and more"),
          supersedes: null,
          closed: true,
        },
      ]);
      if (!leaves)
        expect(editor().getAttribute("contenteditable")).toBe("false");
    },
  );

  it("keeps typing as a draft of its own at once when the save is refused as it leaves, and the editor is left", async () => {
    // The transport asks once more before it sends.
    const leaving = Promise.withResolvers<void>();
    savesThrough(
      vi.fn(async () => {
        await leaving.promise;
        throw new HostRequestAbortedError({
          message: "Host write lifetime ended",
          requestId: "",
          method: "drafts.upsert",
          mayHaveDispatched: false,
        });
      }),
    );
    seams.rows = [landingPoolRow()];
    await openRowDetail();
    await typeMore(" and more");
    await pastDebounce();
    coverInAnotherTab();
    await user.click(screen.getByRole("button", { name: "Back to drafts" }));

    // No time passes: a retry would come only after a second.
    await act(async () => {
      leaving.resolve();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { content: typed("offline new task and more"), supersedes: null },
    ]);
  });

  it("tries again to keep typing as a draft of its own when that could not be saved", async () => {
    savesThrough(vi.fn());
    seams.rows = [landingPoolRow()];
    await openRowDetail();
    await typeMore(" and more");
    coverInAnotherTab();
    const { installLandingDraft } = useLandingDraftStore.getState();
    const install = vi.fn(installLandingDraft).mockImplementationOnce(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    useLandingDraftStore.setState({ installLandingDraft: install });

    await pastDebounce();
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    useLandingDraftStore.setState({ installLandingDraft });

    expect(useLandingDraftStore.getState().drafts).toMatchObject([
      { content: typed("offline new task and more"), supersedes: null },
    ]);
  });

  it("opens in place with its New task chip, and typing saves its pool draft", async () => {
    const row = landingPoolRow();
    seams.rows = [row];
    await openRowDetail();

    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("New task");
    await typeMore("!");
    await pastDebounce();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0].draft).toBe((row as PoolDraftRow).poolDraft);
    expect(savedTexts()[0]).toContain("offline new task!");
  });
});

describe("Drafts dialog: autosave outliving the detail", () => {
  const backButton = (): HTMLElement =>
    screen.getByRole("button", { name: "Back to drafts" });
  const listShown = (): boolean =>
    screen.queryByPlaceholderText("Search drafts") !== null;

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  function holdNextSave() {
    const held = deferred<PoolDraftSaveResult>();
    save.mockReturnValueOnce(held.promise);
    return {
      resolve: (result: PoolDraftSaveResult) =>
        act(async () => {
          held.resolve(result);
          await held.promise;
        }),
      reject: () =>
        act(async () => {
          const settled = held.promise.catch(() => undefined);
          held.reject(new Error("offline"));
          await settled;
        }),
    };
  }

  it("retries a held save that fails after Back, with the latest text and press", async () => {
    const held = holdNextSave();
    await openRowDetail();
    await typeMore("A");
    await pastDebounce();
    expect(save).toHaveBeenCalledTimes(1);
    await user.keyboard("B");
    await user.click(backButton());
    expect(listShown()).toBe(true);

    await held.reject();
    expect(save).toHaveBeenCalledTimes(1);
    await advance(500);
    expect(save).toHaveBeenCalledTimes(1);
    await advance(600);

    expect(save).toHaveBeenCalledTimes(2);
    expect(savedTexts()[1]).toContain("offline chat draftAB");
    expect(save.mock.calls[1]?.[0].press).toBe(
      capture.mock.results.at(-1)?.value,
    );
  });

  it("retries a rejected leave-flush at 1, 2, 4, 8, 16 and 30 s, then stops", async () => {
    save.mockRejectedValue(new Error("offline"));
    await openRowDetail();
    await typeMore("!");
    await user.click(backButton());
    expect(save).toHaveBeenCalledTimes(1);

    let sent = 1;
    for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
      // The test clock also follows real time, so each wait is bracketed
      // with margin on both sides rather than at its exact edge.
      await advance(wait / 2);
      expect(save).toHaveBeenCalledTimes(sent);
      await advance(wait / 2 + 100);
      sent += 1;
      expect(save).toHaveBeenCalledTimes(sent);
    }
    await advance(60_000);
    expect(save).toHaveBeenCalledTimes(7);
  });

  it("sends pending text at once on pagehide", async () => {
    await openRowDetail();
    await typeMore("!");
    expect(save).toHaveBeenCalledTimes(0);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(save).toHaveBeenCalledTimes(1);
    expect(savedTexts()[0]).toContain("offline chat draft!");
  });

  it("sends pending text at once when the page becomes hidden", async () => {
    await openRowDetail();
    await typeMore("!");
    expect(save).toHaveBeenCalledTimes(0);
    const original = Object.getOwnPropertyDescriptor(
      Document.prototype,
      "visibilityState",
    );
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    try {
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });

      expect(save).toHaveBeenCalledTimes(1);
      expect(savedTexts()[0]).toContain("offline chat draft!");
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
      if (original !== undefined) {
        Object.defineProperty(Document.prototype, "visibilityState", original);
      }
    }
  });

  it("refreshes the list once, after the last save settles", async () => {
    const held = holdNextSave();
    await openRowDetail();
    await typeMore("A");
    await pastDebounce();
    await user.keyboard("B");
    await user.click(backButton());
    expect(refresh).not.toHaveBeenCalled();

    await held.resolve("saved");
    await advance(0);

    expect(save).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes the list once after a refused save when the detail was already left", async () => {
    const held = holdNextSave();
    await openRowDetail();
    await typeMore("A");
    await pastDebounce();
    await user.click(backButton());
    expect(refresh).not.toHaveBeenCalled();

    await held.resolve("update-required");

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("goes back to the list and sends nothing when the account changes with pending text", async () => {
    await openRowDetail();
    await typeMore("!");

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "other", username: "other" },
      });
    });
    expect(listShown()).toBe(true);
    await pastDebounce();
    await advance(60_000);

    expect(save).not.toHaveBeenCalled();
  });

  it("stops retrying when the account changes while a save is held", async () => {
    const held = holdNextSave();
    await openRowDetail();
    await typeMore("A");
    await pastDebounce();
    expect(save).toHaveBeenCalledTimes(1);

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "other", username: "other" },
      });
    });
    await held.reject();
    await advance(60_000);

    expect(save).toHaveBeenCalledTimes(1);
  });

  it("keeps the text editable after a rejected save", async () => {
    save.mockRejectedValueOnce(new Error("offline"));
    await openRowDetail();
    await typeMore("!");
    await pastDebounce();

    expect(save).toHaveBeenCalledTimes(1);
    expect(editor().getAttribute("contenteditable")).toBe("true");
  });
});
