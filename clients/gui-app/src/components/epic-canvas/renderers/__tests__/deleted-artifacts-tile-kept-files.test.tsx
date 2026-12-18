import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  EDITOR_OF_LIVE_TASK,
  openLaneRig,
} from "@/stores/epics/open-epic/test-support/lane-arm-rig";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { KeptFileEntry } from "@traycer/protocol/host/epic/kept-files";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { createAppQueryClient } from "@/lib/query-client";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  connectedIndexSession,
  deletionsStated,
  indexSessionOnLane,
} from "@/stores/epics/artifact-index/test-support/index-session-on-lane";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";

/*
 * The Kept files section of the Deleted tile, through the real tile, the real
 * query and mutation hooks and a real open-epic store. Only the host client is
 * faked: it records every kept-file call and answers from `state`.
 */
type KeptCall = { readonly method: string; readonly params: unknown };

const EPIC_ID = "epic-a";

type HostState = {
  role: PermissionRole | null;
  /** The list answer for each cursor, read when the call arrives. */
  lists: Map<string | null, unknown>;
  reads: Map<string, unknown>;
  restore: unknown;
  remove: unknown;
  /** Every kept-file call the host received, in order. */
  kept: KeptCall[];
  /** The deleted list's answer. */
  deletedSource: "records" | "legacy";
  /** The records page the deleted list answers while its source is records. */
  deletedPage: { entries: unknown[]; nextCursor: string | null };
  /** While set, the deleted list's first page fails. */
  failDeleted: boolean;
  /** While set, a kept-file list read of the task it names is answered once the returned promise settles; the answer is the one read when it was sent. */
  holdList: ((epicId: string) => Promise<void>) | null;
  /** While set, every kept-file list read fails. */
  failList: boolean;
  /** The abort signal each kept-file list read was sent with, by its params. */
  signals: Map<unknown, AbortSignal>;
};

const state = vi.hoisted((): HostState => ({
  role: "owner",
  lists: new Map(),
  reads: new Map(),
  restore: null,
  remove: null,
  kept: [],
  deletedSource: "records",
  deletedPage: { entries: [], nextCursor: null },
  failDeleted: false,
  holdList: null,
  failList: false,
  signals: new Map(),
}));

const hostClient = vi.hoisted(() => {
  const send = (
    method: string,
    params: {
      readonly keptId?: string;
      readonly cursor?: string | null;
      readonly epicId?: string;
    },
  ): Promise<unknown> => {
    if (method.startsWith("epic.keptFiles.")) {
      state.kept.push({ method, params });
      const keptId = params.keptId ?? "";
      const cursor = params.cursor ?? null;
      if (method === "epic.keptFiles.list") {
        if (state.failList)
          return Promise.reject(new Error("the host could not list"));
        const sentWith = state.lists.get(cursor);
        return (
          state.holdList?.(params.epicId ?? "") ?? Promise.resolve()
        ).then(() => sentWith);
      }
      if (method === "epic.keptFiles.read")
        return Promise.resolve(state.reads.get(keptId));
      if (method === "epic.keptFiles.restore")
        return Promise.resolve(state.restore);
      return Promise.resolve(state.remove);
    }
    if (method === "epic.deletedArtifacts.read")
      return Promise.resolve({
        source: "records",
        kind: "unavailable",
        reason: "notStored",
      });
    if (method === "epic.deletedArtifacts.list") {
      if (state.failDeleted)
        return Promise.reject(new Error("the host could not list deleted"));
      return Promise.resolve(
        state.deletedSource === "records"
          ? { source: "records", ...state.deletedPage }
          : {
              source: "legacy",
              entries: [
                {
                  artifactId: "artifact-a",
                  title: "Recovered plan",
                  deletedAt: 1_700_000_000_000,
                  versionCount: 1,
                  lastContentHash: "a".repeat(64),
                  lastObservationId: "observation-a",
                  unrestorable: null,
                },
              ],
              nextCursor: null,
            },
      );
    }
    return Promise.resolve({ kind: "unavailable", reason: "unsupported_kind" });
  };
  return {
    getActiveHostId: () => "host-a",
    getRequestContextUserId: () => "user-a",
    request: send,
    requestWithSignal: (
      method: string,
      params: { readonly cursor?: string | null },
      signal: AbortSignal,
    ): Promise<unknown> => {
      state.signals.set(params, signal);
      return send(method, params);
    },
  };
});

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => hostClient,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => true,
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => state.role,
}));

import { DeletedArtifactsTile } from "../deleted-artifacts-tile";
import { KeptFilesSection } from "@/components/epic-canvas/deleted-artifacts/kept-files-section";

const KEPT_METHODS = {
  "epic.keptFiles.list": { major: 1, minor: 0 },
  "epic.keptFiles.read": { major: 1, minor: 0 },
  "epic.keptFiles.restore": { major: 1, minor: 0 },
  "epic.keptFiles.remove": { major: 1, minor: 0 },
};

type KeptRow = Extract<
  KeptFileEntry,
  { status: "kept" | "kept-with-conflict" }
>;

const kept = (keptId: string, path: string): KeptRow => ({
  status: "kept",
  keptId,
  path,
  reason: "parent-deleted",
  keptAt: 1_700_000_000_000,
  size: 12,
});

const listed = (
  entries: readonly KeptFileEntry[],
  nextCursor: string | null,
  incomplete: "changed" | "unsettled" | "unsupported" | "unaddressable" | null,
) => ({ state: "listed", entries, nextCursor, incomplete });

const callsOf = (method: string): KeptCall[] =>
  state.kept.filter((call) => call.method === method);
const listsOf = (epicId: string): KeptCall[] =>
  callsOf("epic.keptFiles.list").filter(
    (call) =>
      call.params !== null &&
      typeof call.params === "object" &&
      "epicId" in call.params &&
      call.params.epicId === epicId,
  );
/** Whether each of `calls` was aborted by the time it is asked. */
const abortedOf = (calls: readonly KeptCall[]): (boolean | undefined)[] =>
  calls.map((call) => state.signals.get(call.params)?.aborted);
const listCursors = (): unknown[] =>
  callsOf("epic.keptFiles.list").map((call) =>
    call.params !== null &&
    typeof call.params === "object" &&
    "cursor" in call.params
      ? call.params.cursor
      : undefined,
  );

let queryClient = createAppQueryClient();
let handle: OpenedStoreForTest | null = null;
let deliverDeletion: (() => Promise<void>) | null = null;
/** The task's index session while it is read through the lane; `null` reads the projection. */
let indexSession: ArtifactIndexSession | null = null;
const indexSessions: ArtifactIndexSession[] = [];

beforeEach(() => {
  toast.mockReset();
  toast.error.mockReset();
  state.role = "owner";
  state.lists = new Map();
  state.reads = new Map();
  state.restore = null;
  state.remove = null;
  state.kept = [];
  state.deletedSource = "records";
  state.deletedPage = { entries: [], nextCursor: null };
  state.failDeleted = false;
  state.holdList = null;
  state.failList = false;
  state.signals = new Map();
  queryClient = createAppQueryClient();
  // The app's one retry of a failed read, without its wait.
  queryClient.setDefaultOptions({
    ...queryClient.getDefaultOptions(),
    queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
  });
  resetNegotiatedManifests();
  recordNegotiatedHostManifest("host-a", {
    "epic.deletedArtifacts.list": { major: 2, minor: 0 },
    "epic.deletedArtifacts.read": { major: 1, minor: 0 },
    "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
    ...KEPT_METHODS,
  });
});

afterEach(() => {
  cleanup();
  handle?.dispose();
  handle = null;
  deliverDeletion = null;
  indexSession = null;
  for (const session of indexSessions.splice(0)) session.dispose();
  queryClient.clear();
  resetNegotiatedManifests();
});

async function openTask(): Promise<void> {
  const rig = openLaneRig({ unaries: absentLaneUnaries() });
  handle = rig.handle;
  rig.openLaneSockets();
  await act(async () => {
    rig.deliverStatusSnapshot("epoch-1", EDITOR_OF_LIVE_TASK);
    rig.deliverStateTombstones("epoch-1", "cold", 1, []);
    await rig.handle.flush();
  });
  deliverDeletion = async () => {
    await act(async () => {
      rig.deliverStateDelta("epoch-1", 2, {
        artifactTombstones: [
          {
            kind: "spec",
            id: "artifact-new",
            title: "New",
            deletedAt: new Date(1_700_000_000_000).toISOString(),
            revision: 2,
          },
        ],
        epicMeta: null,
      });
      await rig.handle.flush();
    });
  };
}

/** What the task's tiles are drawn inside, with the index session as it stands now. */
function providers(children: ReactNode): ReactNode {
  if (handle === null) throw new Error("no task is open");
  return (
    <ArtifactIndexSessionContext value={indexSession}>
      <EpicSessionContext value={handle}>
        <QueryClientProvider client={queryClient}>
          <PaneVisibilityContext value>
            <TabBodySelectedContext value>{children}</TabBodySelectedContext>
          </PaneVisibilityContext>
        </QueryClientProvider>
      </EpicSessionContext>
    </ArtifactIndexSessionContext>
  );
}

const tileOf = (epicId: string): ReactNode => (
  <DeletedArtifactsTile node={makeDeletedArtifactsTileRef(epicId, "host-a")} />
);

const mountTile = (): RenderResult => render(providers(tileOf(EPIC_ID)));

async function renderTile(): Promise<RenderResult> {
  await openTask();
  return mountTile();
}

/** The task's work runs out: every delivery and read it has made has landed. */
async function idle(): Promise<void> {
  await act(async () => {
    await handle?.flush();
  });
}

const findRegion = (): Promise<HTMLElement> =>
  screen.findByRole("region", { name: "Kept files" });
const queryRegion = (): HTMLElement | null =>
  screen.queryByRole("region", { name: "Kept files" });
const press = (container: HTMLElement, name: string): void => {
  fireEvent.click(within(container).getByRole("button", { name }));
};
const openCopyLabels = (region: HTMLElement): string[] =>
  within(region)
    .getAllByRole("button", { name: /^Open copy of / })
    .map((button) => button.getAttribute("aria-label") ?? "");
const deletedEntry = (title: string) => ({
  artifactId: `artifact-${title}`,
  deleteId: `delete-${title}`,
  deletedAt: 1_700_000_000_000,
  title,
  kind: "spec",
});

const NOTES = kept("k-notes", "Project/Sub/Notes.md");
const PLAN = kept("k-plan", "Project/Plan.md");
const CONTENTLESS: KeptRow = {
  ...kept("k-notes", "Project/Sub/Notes.md"),
  size: null,
};

describe("the Kept files section of the Deleted tile", () => {
  it("shows no section and sends no list call to a host that does not advertise kept files", async () => {
    resetNegotiatedManifests();
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": { major: 2, minor: 0 },
      "epic.deletedArtifacts.read": { major: 1, minor: 0 },
      "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
    });
    state.lists.set(null, listed([NOTES], null, null));
    await renderTile();
    await screen.findByTestId("deleted-artifacts-tile");
    expect(queryRegion()).toBeNull();
    expect(callsOf("epic.keptFiles.list")).toEqual([]);
  });

  it("shows no section for an empty complete list or a computer that cannot keep files", async () => {
    state.lists.set(null, listed([], null, null));
    await renderTile();
    await waitFor(() => expect(callsOf("epic.keptFiles.list")).toHaveLength(1));
    expect(queryRegion()).toBeNull();

    state.lists.set(null, { state: "unavailable", reason: "platform" });
    await act(() => queryClient.invalidateQueries());
    await waitFor(() => expect(callsOf("epic.keptFiles.list")).toHaveLength(2));
    expect(queryRegion()).toBeNull();
  });

  it("lists each kept file with its name, its folder path and why it was kept, in the host's order", async () => {
    state.lists.set(null, listed([NOTES, PLAN], null, null));
    await renderTile();
    const region = await findRegion();
    expect(openCopyLabels(region)).toEqual([
      "Open copy of Notes.md",
      "Open copy of Plan.md",
    ]);
    expect(region.textContent).toContain("Project / Sub");
    expect(region.textContent).toContain("Kept after its folder was deleted");
    expect(callsOf("epic.keptFiles.list")[0]?.params).toMatchObject({
      epicId: EPIC_ID,
      cursor: null,
    });
  });

  it("also shows the section on a host that answers the deleted list the legacy way", async () => {
    state.deletedSource = "legacy";
    resetNegotiatedManifests();
    recordNegotiatedHostManifest("host-a", {
      "epic.deletedArtifacts.list": { major: 1, minor: 0 },
      ...KEPT_METHODS,
    });
    state.lists.set(null, listed([NOTES], null, null));
    await renderTile();
    expect(
      within(await findRegion()).getByRole("button", {
        name: "Open copy of Notes.md",
      }),
    ).toBeTruthy();
  });

  describe("the read-only copy", () => {
    it("shows a text file's text in a dialog with no editor, and keeps the row when closed", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      state.reads.set("k-notes", {
        kind: "text",
        text: "Remember the milk",
        truncated: false,
        size: 17,
      });
      await renderTile();
      press(await findRegion(), "Open copy of Notes.md");
      const dialog = await screen.findByRole("dialog");
      expect(await within(dialog).findByText("Remember the milk")).toBeTruthy();
      expect(dialog.textContent).toContain("Read-only copy");
      expect(within(dialog).queryByRole("textbox")).toBeNull();
      expect(callsOf("epic.keptFiles.read")[0]?.params).toEqual({
        epicId: EPIC_ID,
        keptId: "k-notes",
      });

      press(dialog, "Close");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(openCopyLabels(await findRegion())).toEqual([
        "Open copy of Notes.md",
      ]);
    });

    it("says a binary file can't be previewed", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      state.reads.set("k-notes", { kind: "binary", size: 90 });
      await renderTile();
      press(await findRegion(), "Open copy of Notes.md");
      const dialog = await screen.findByRole("dialog");
      expect(
        await within(dialog).findByText("This file can't be previewed."),
      ).toBeTruthy();
    });

    it("says only the start of a truncated file is shown", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      state.reads.set("k-notes", {
        kind: "text",
        text: "The first part",
        truncated: true,
        size: 99_000_000,
      });
      await renderTile();
      press(await findRegion(), "Open copy of Notes.md");
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText("The first part");
      expect(dialog.textContent.toLowerCase()).toContain("start");
    });

    it("lets a viewer open a copy", async () => {
      state.role = null;
      state.lists.set(null, listed([NOTES], null, null));
      state.reads.set("k-notes", {
        kind: "text",
        text: "Viewer text",
        truncated: false,
        size: 11,
      });
      await renderTile();
      press(await findRegion(), "Open copy of Notes.md");
      expect(await screen.findByText("Viewer text")).toBeTruthy();
    });
  });

  describe("restore", () => {
    it("restores once with the file's id, shows where it landed and lists again", async () => {
      state.lists.set(null, listed([NOTES, PLAN], null, null));
      state.restore = { status: "restored", path: "Project/Notes-2.md" };
      await renderTile();
      const region = await findRegion();
      state.lists.set(null, listed([PLAN], null, null));
      press(region, "Restore Notes.md");

      expect(
        await screen.findByText("Restored to Project / Notes-2.md"),
      ).toBeTruthy();
      expect(callsOf("epic.keptFiles.restore")).toEqual([
        {
          method: "epic.keptFiles.restore",
          params: { epicId: EPIC_ID, keptId: "k-notes" },
        },
      ]);
      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of Plan.md"]),
      );
    });

    it("shows a refusal beside the row and keeps the row", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      state.restore = { status: "not-restored", reason: "stale" };
      await renderTile();
      press(await findRegion(), "Restore Notes.md");
      expect(
        await screen.findByText("This file changed. Refresh and try again."),
      ).toBeTruthy();
      expect(openCopyLabels(await findRegion())).toEqual([
        "Open copy of Notes.md",
      ]);
    });
  });

  describe("remove for good", () => {
    it("sends nothing when the confirmation is cancelled", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      await renderTile();
      press(await findRegion(), "Remove Notes.md for good");
      const dialog = await screen.findByRole("dialog", {
        name: "Remove this kept file?",
      });
      expect(dialog.textContent).toContain("Notes.md");
      press(dialog, "Cancel");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(callsOf("epic.keptFiles.remove")).toEqual([]);
    });

    it("removes once when confirmed and lists again", async () => {
      state.lists.set(null, listed([NOTES, PLAN], null, null));
      state.remove = { status: "removed" };
      await renderTile();
      const region = await findRegion();
      state.lists.set(null, listed([PLAN], null, null));
      press(region, "Remove Notes.md for good");
      press(
        await screen.findByRole("dialog", { name: "Remove this kept file?" }),
        "Remove for good",
      );

      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of Plan.md"]),
      );
      expect(callsOf("epic.keptFiles.remove")).toEqual([
        {
          method: "epic.keptFiles.remove",
          params: { epicId: EPIC_ID, keptId: "k-notes" },
        },
      ]);
    });
  });

  it("gives a viewer no enabled Restore or Remove control", async () => {
    state.role = null;
    state.lists.set(null, listed([NOTES], null, null));
    await renderTile();
    const region = await findRegion();
    for (const name of ["Restore Notes.md", "Remove Notes.md for good"]) {
      const control = within(region).queryByRole("button", { name });
      expect(control === null || control.hasAttribute("disabled")).toBe(true);
    }
  });

  it("shows an unresolved entry with no Restore, Remove or Open copy", async () => {
    state.lists.set(
      null,
      listed([{ status: "unresolved", keptId: "k-wait" }, PLAN], null, null),
    );
    await renderTile();
    const region = await findRegion();
    expect(region.textContent).toContain("Still being kept…");
    expect(
      within(region).getAllByRole("button", { name: /^Restore / }),
    ).toHaveLength(1);
    expect(
      within(region).getAllByRole("button", { name: /^Remove .* for good$/ }),
    ).toHaveLength(1);
    expect(openCopyLabels(region)).toEqual(["Open copy of Plan.md"]);
  });

  it("offers a content-less entry only Dismiss and Remove, never Open copy or Restore", async () => {
    state.lists.set(null, listed([CONTENTLESS, PLAN], null, null));
    await renderTile();
    const region = await findRegion();
    expect(
      within(region).queryByRole("button", { name: "Open copy of Notes.md" }),
    ).toBeNull();
    expect(
      within(region).queryByRole("button", { name: "Restore Notes.md" }),
    ).toBeNull();
    expect(
      within(region).getByRole("button", { name: "Dismiss Notes.md" }),
    ).toBeTruthy();
    expect(
      within(region).getByRole("button", { name: "Restore Plan.md" }),
    ).toBeTruthy();
  });

  describe("an incomplete list", () => {
    it("notes that files may be missing, even with no entries, and lists again on Refresh", async () => {
      state.lists.set(null, listed([], null, "changed"));
      await renderTile();
      const region = await findRegion();
      expect(region.textContent).toContain(
        "This list may be missing files that changed while it loaded.",
      );
      state.lists.set(null, listed([PLAN], null, null));
      press(region, "Refresh");
      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of Plan.md"]),
      );
      expect(callsOf("epic.keptFiles.list")).toHaveLength(2);
    });
  });

  it("says kept files can't be checked right now when the host is not holding them, and Retry lists again", async () => {
    state.lists.set(null, { state: "unavailable", reason: "not-held" });
    await renderTile();
    const region = await findRegion();
    expect(region.textContent).toContain(
      "Kept files can't be checked right now.",
    );
    state.lists.set(null, listed([PLAN], null, null));
    press(region, "Retry");
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Plan.md"]),
    );
  });

  it("loads the next page with its cursor and appends the rows", async () => {
    state.lists.set(null, listed([NOTES], "after-notes", null));
    state.lists.set("after-notes", listed([PLAN], null, null));
    await renderTile();
    const region = await findRegion();
    expect(listCursors()).toEqual([null]);
    press(region, "Load more");
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Notes.md", "Open copy of Plan.md"]),
    );
    expect(listCursors()).toEqual([null, "after-notes"]);
  });

  it("offers a Retry when the next page is unavailable and asks for the same cursor again", async () => {
    state.lists.set(null, listed([NOTES], "after-notes", null));
    state.lists.set("after-notes", {
      state: "unavailable",
      reason: "not-held",
    });
    await renderTile();
    press(await findRegion(), "Load more");
    const failed = await screen.findByText("Couldn't load more kept files.");
    const region = screen.getByRole("region", { name: "Kept files" });
    expect(region.contains(failed)).toBe(true);
    expect(
      within(region).queryByRole("button", { name: "Load more" }),
    ).toBeNull();

    state.lists.set("after-notes", listed([PLAN], null, null));
    press(region, "Retry");
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Notes.md", "Open copy of Plan.md"]),
    );
    expect(listCursors()).toEqual([null, "after-notes", "after-notes"]);
  });

  it("offers Refresh list when a copy is stale and opens the fresh copy afterwards", async () => {
    state.lists.set(null, listed([NOTES], null, null));
    state.reads.set("k-notes", { kind: "unavailable", reason: "stale" });
    await renderTile();
    press(await findRegion(), "Open copy of Notes.md");
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "This file changed. Refresh and try again.",
      ),
    ).toBeTruthy();

    state.lists.set(
      null,
      listed([{ ...NOTES, keptId: "k-notes-2" }], null, null),
    );
    state.reads.set("k-notes-2", {
      kind: "text",
      text: "fresh text",
      truncated: false,
      size: 10,
    });
    press(dialog, "Refresh list");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(callsOf("epic.keptFiles.list")).toHaveLength(2));

    press(
      await screen.findByRole("region", { name: "Kept files" }),
      "Open copy of Notes.md",
    );
    expect(await screen.findByText("fresh text")).toBeTruthy();
    expect(callsOf("epic.keptFiles.read").map((call) => call.params)).toEqual([
      { epicId: EPIC_ID, keptId: "k-notes" },
      { epicId: EPIC_ID, keptId: "k-notes-2" },
    ]);
  });

  it("lists kept files again when the deleted-artifacts slice changes", async () => {
    state.lists.set(null, listed([NOTES], null, null));
    await renderTile();
    await findRegion();
    state.lists.set(null, listed([NOTES, PLAN], null, null));
    if (deliverDeletion === null) throw new Error("the tile is not rendered");
    await deliverDeletion();
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Notes.md", "Open copy of Plan.md"]),
    );
  });

  it("lists kept files again once for each deletions cue the index lane reports after mount", async () => {
    const { lane, session } = await connectedIndexSession(EPIC_ID);
    indexSession = session;
    indexSessions.push(session);
    state.lists.set(null, listed([NOTES], null, null));
    await renderTile();
    await findRegion();
    expect(listCursors()).toEqual([null]);

    state.lists.set(null, listed([NOTES, PLAN], null, null));
    act(() => lane.touchDeletions());
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Notes.md", "Open copy of Plan.md"]),
    );
    expect(listCursors()).toEqual([null, null]);

    act(() => lane.touchDeletions());
    await waitFor(() => expect(listCursors()).toEqual([null, null, null]));
  });

  it("shows only the read made after a cue that came before the first list answered: the first read's answer is never shown", async () => {
    const { lane, session } = await connectedIndexSession(EPIC_ID);
    indexSession = session;
    indexSessions.push(session);
    state.lists.set(null, listed([NOTES], null, null));
    const release = Promise.withResolvers<void>();
    state.holdList = () => release.promise;
    await renderTile();
    await waitFor(() => expect(listCursors()).toEqual([null]));

    state.holdList = null;
    state.lists.set(null, listed([PLAN], null, null));
    act(() => lane.touchDeletions());
    await waitFor(() => expect(listCursors()).toEqual([null, null]));
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Plan.md"]),
    );

    release.resolve();
    await act(async () => {
      await handle?.flush();
    });
    expect(
      openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
    ).toEqual(["Open copy of Plan.md"]);
    expect(listCursors()).toEqual([null, null]);
  });

  it("does not list kept files again when the projection's deleted set changes while the task is read through the lane", async () => {
    const { session } = await connectedIndexSession(EPIC_ID);
    indexSession = session;
    indexSessions.push(session);
    state.lists.set(null, listed([NOTES], null, null));
    await renderTile();
    await findRegion();
    expect(listCursors()).toEqual([null]);

    state.lists.set(null, listed([NOTES, PLAN], null, null));
    if (deliverDeletion === null) throw new Error("the tile is not rendered");
    await deliverDeletion();
    await act(async () => {
      await handle?.flush();
    });

    expect(listCursors()).toEqual([null]);
    expect(
      openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
    ).toEqual(["Open copy of Notes.md"]);
  });

  describe("reopened after a cue the lane stated while it was closed", () => {
    it("reads a new first page and shows its entries", async () => {
      const { lane, session } = await connectedIndexSession(EPIC_ID);
      indexSession = session;
      indexSessions.push(session);
      state.lists.set(null, listed([NOTES], null, null));
      const view = await renderTile();
      await findRegion();
      view.unmount();

      state.lists.set(null, listed([PLAN], null, null));
      act(() => lane.touchDeletions());
      mountTile();

      expect(openCopyLabels(await findRegion())).toEqual([
        "Open copy of Plan.md",
      ]);
      expect(listCursors()).toEqual([null, null]);
    });

    it("reads nothing and shows the cached entries when the cue has not moved", async () => {
      const { session } = await connectedIndexSession(EPIC_ID);
      indexSession = session;
      indexSessions.push(session);
      state.lists.set(null, listed([NOTES], null, null));
      const view = await renderTile();
      await findRegion();
      view.unmount();

      mountTile();

      expect(openCopyLabels(await findRegion())).toEqual([
        "Open copy of Notes.md",
      ]);
      await idle();
      expect(listCursors()).toEqual([null]);
    });
  });

  describe("Load more over a first page being read again", () => {
    const NEW = kept("k-new", "Project/New.md");

    async function openWithNextPage(): Promise<{
      readonly lane: FakeEpicIndexLane;
    }> {
      const { lane, session } = await connectedIndexSession(EPIC_ID);
      indexSession = session;
      indexSessions.push(session);
      state.lists.set(null, listed([NOTES], "after-notes", null));
      state.lists.set("after-notes", listed([PLAN], null, null));
      await renderTile();
      await findRegion();
      return { lane };
    }

    const loadMoreButton = (): HTMLElement =>
      within(screen.getByRole("region", { name: "Kept files" })).getByRole(
        "button",
        { name: "Load more" },
      );

    it("keeps the old entries, refuses Load more until the new first page answers, and then sends that page's cursor", async () => {
      const { lane } = await openWithNextPage();
      state.lists.set(null, listed([NEW], "after-new", null));
      state.lists.set("after-new", listed([PLAN], null, null));
      const release = Promise.withResolvers<void>();
      state.holdList = () => release.promise;
      act(() => lane.touchDeletions());
      await waitFor(() => expect(listCursors()).toEqual([null, null]));

      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Notes.md"]);
      expect(loadMoreButton().hasAttribute("disabled")).toBe(true);
      fireEvent.click(loadMoreButton());
      await idle();
      expect(listCursors()).toEqual([null, null]);

      state.holdList = null;
      release.resolve();
      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of New.md"]),
      );
      expect(loadMoreButton().hasAttribute("disabled")).toBe(false);
      fireEvent.click(loadMoreButton());
      await waitFor(() =>
        expect(listCursors()).toEqual([null, null, "after-new"]),
      );
    });

    it("offers no Load more and sends no read with the old cursor when the new first page fails", async () => {
      const { lane } = await openWithNextPage();
      state.failList = true;
      act(() => lane.touchDeletions());

      await screen.findByRole("button", { name: "Retry" });
      expect(
        within(screen.getByRole("region", { name: "Kept files" })).queryByRole(
          "button",
          { name: "Load more" },
        ),
      ).toBeNull();
      expect(
        listCursors().filter((cursor) => cursor === "after-notes"),
      ).toEqual([]);
    });

    it("drops a later page of an earlier generation, and lists only the new first page until Load more", async () => {
      const { lane } = await openWithNextPage();
      fireEvent.click(loadMoreButton());
      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of Notes.md", "Open copy of Plan.md"]),
      );
      expect(listCursors()).toEqual([null, "after-notes"]);

      state.lists.set(null, listed([NEW], "after-notes", null));
      act(() => lane.touchDeletions());

      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of New.md"]),
      );
      await idle();
      expect(listCursors()).toEqual([null, "after-notes", null]);
      fireEvent.click(loadMoreButton());
      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of New.md", "Open copy of Plan.md"]),
      );
      expect(listCursors()).toEqual([null, "after-notes", null, "after-notes"]);
    });

    it("off the lane, refuses Load more while a projection change reads the first page again, then sends the cursor the new page names", async () => {
      state.lists.set(null, listed([NOTES], "after-notes", null));
      await renderTile();
      await findRegion();
      state.lists.set(null, listed([NEW], "after-new", null));
      state.lists.set("after-new", listed([PLAN], null, null));
      const release = Promise.withResolvers<void>();
      state.holdList = () => release.promise;
      if (deliverDeletion === null) throw new Error("the tile is not rendered");
      await deliverDeletion();
      await waitFor(() => expect(listCursors()).toEqual([null, null]));

      expect(loadMoreButton().hasAttribute("disabled")).toBe(true);
      fireEvent.click(loadMoreButton());
      await idle();
      expect(listCursors()).toEqual([null, null]);

      state.holdList = null;
      release.resolve();
      await waitFor(() =>
        expect(
          openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
        ).toEqual(["Open copy of New.md"]),
      );
      expect(loadMoreButton().hasAttribute("disabled")).toBe(false);
      fireEvent.click(loadMoreButton());
      await waitFor(() =>
        expect(listCursors()).toEqual([null, null, "after-new"]),
      );
    });
  });

  describe("entering the index lane from the projection", () => {
    it("reads nothing while the lane's cue is still 0, and once when it moves, with no read cancelled", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      const view = await renderTile();
      await findRegion();
      expect(listCursors()).toEqual([null]);

      const lane = new FakeEpicIndexLane({ autoConnect: false, mode: "sync" });
      const session = indexSessionOnLane(EPIC_ID, lane);
      indexSessions.push(session);
      indexSession = session;
      act(() => view.rerender(providers(tileOf(EPIC_ID))));
      await idle();
      expect(session.store.getState().deletionsCue).toBe(0);
      expect(listCursors()).toEqual([null]);

      await act(async () => {
        lane.session.connect();
        await deletionsStated(session);
      });
      await waitFor(() => expect(listCursors()).toEqual([null, null]));
      await idle();
      expect(listCursors()).toEqual([null, null]);
      expect(abortedOf(callsOf("epic.keptFiles.list"))).toEqual([false, false]);
    });

    it("reads once when the lane's cue is already above 0, with no read cancelled", async () => {
      state.lists.set(null, listed([NOTES], null, null));
      const view = await renderTile();
      await findRegion();
      expect(listCursors()).toEqual([null]);

      const { session } = await connectedIndexSession(EPIC_ID);
      indexSessions.push(session);
      indexSession = session;
      act(() => view.rerender(providers(tileOf(EPIC_ID))));
      await waitFor(() => expect(listCursors()).toEqual([null, null]));
      await idle();

      expect(listCursors()).toEqual([null, null]);
      expect(abortedOf(callsOf("epic.keptFiles.list"))).toEqual([false, false]);
    });
  });

  it("leaves another task's read in flight alone when one task lists its kept files again", async () => {
    state.lists.set(null, { state: "unavailable", reason: "not-held" });
    await renderTile();
    const regionA = await findRegion();
    const release = Promise.withResolvers<void>();
    state.holdList = (epicId) =>
      epicId === "epic-b" ? release.promise : Promise.resolve();
    render(providers(<KeptFilesSection epicId="epic-b" canChange={false} />));
    await waitFor(() => expect(listsOf("epic-b")).toHaveLength(1));

    press(regionA, "Retry");
    await waitFor(() => expect(listsOf(EPIC_ID)).toHaveLength(2));
    await idle();

    expect(listsOf("epic-b")).toHaveLength(1);
    expect(abortedOf(listsOf("epic-b"))).toEqual([false]);
    release.resolve();
    await idle();
    expect(listsOf("epic-b")).toHaveLength(1);
  });

  it("shows only the read made after a projection change that came before the first list answered: the first read's answer is never shown", async () => {
    state.lists.set(null, listed([NOTES], null, null));
    const release = Promise.withResolvers<void>();
    state.holdList = () => release.promise;
    await renderTile();
    await waitFor(() => expect(listCursors()).toEqual([null]));

    state.holdList = null;
    state.lists.set(null, listed([PLAN], null, null));
    if (deliverDeletion === null) throw new Error("the tile is not rendered");
    await deliverDeletion();
    await waitFor(() => expect(listCursors()).toEqual([null, null]));
    await waitFor(() =>
      expect(
        openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
      ).toEqual(["Open copy of Plan.md"]),
    );

    release.resolve();
    await idle();
    expect(
      openCopyLabels(screen.getByRole("region", { name: "Kept files" })),
    ).toEqual(["Open copy of Plan.md"]);
    expect(listCursors()).toEqual([null, null]);
  });

  describe("a failed read of the Deleted list on the index lane", () => {
    const previewOf = (title: string): HTMLElement =>
      screen.getByRole("button", {
        name: `Preview deleted artifact ${title}`,
        hidden: true,
      });
    const loadMoreOf = (): HTMLElement =>
      screen.getByRole("button", { name: "Load more", hidden: true });

    it("keeps the layout, the old entries and an open kept-file copy, disables Load more, and shows the new page once Retry succeeds", async () => {
      const { lane, session } = await connectedIndexSession(EPIC_ID);
      indexSession = session;
      indexSessions.push(session);
      state.deletedPage = {
        entries: [deletedEntry("Old")],
        nextCursor: "after-old",
      };
      state.lists.set(null, listed([NOTES], null, null));
      state.reads.set("k-notes", {
        kind: "text",
        text: "Remember the milk",
        truncated: false,
        size: 17,
      });
      await renderTile();
      const region = await findRegion();
      press(region, "Open copy of Notes.md");
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText("Remember the milk");

      state.failDeleted = true;
      state.deletedPage = {
        entries: [deletedEntry("New")],
        nextCursor: "after-new",
      };
      act(() => lane.touchDeletions());
      await screen.findByText("Couldn't refresh deleted artifacts.");

      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(
        screen.getByRole("region", { name: "Kept files", hidden: true }),
      ).toBe(region);
      expect(previewOf("Old")).toBeTruthy();
      expect(loadMoreOf().hasAttribute("disabled")).toBe(true);

      state.failDeleted = false;
      fireEvent.click(
        screen.getByRole("button", { name: "Retry", hidden: true }),
      );
      await screen.findByRole("button", {
        name: "Preview deleted artifact New",
        hidden: true,
      });
      expect(
        screen.queryByText("Couldn't refresh deleted artifacts."),
      ).toBeNull();
      await waitFor(() =>
        expect(loadMoreOf().hasAttribute("disabled")).toBe(false),
      );
      expect(screen.getByRole("dialog")).toBe(dialog);
    });

    it("shows the legacy error view, and brings back none of the records page an earlier generation read, when a generation fails after a legacy answer", async () => {
      const { lane, session } = await connectedIndexSession(EPIC_ID);
      indexSession = session;
      indexSessions.push(session);
      state.deletedPage = {
        entries: [deletedEntry("Old")],
        nextCursor: null,
      };
      state.lists.set(null, listed([NOTES], null, null));
      await renderTile();
      await screen.findByRole("button", {
        name: "Preview deleted artifact Old",
      });

      state.deletedSource = "legacy";
      act(() => lane.touchDeletions());
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: "Preview deleted artifact Old",
          }),
        ).toBeNull(),
      );

      state.failDeleted = true;
      act(() => lane.touchDeletions());

      await screen.findByText("Couldn't load deleted artifacts.");
      expect(
        screen.queryByRole("button", { name: "Preview deleted artifact Old" }),
      ).toBeNull();
    });
  });

  describe("a failed refetch of the Deleted list after it answered the legacy way", () => {
    const isDeletedList = (query: { readonly queryKey: readonly unknown[] }) =>
      JSON.stringify(query.queryKey).includes("epic.deletedArtifacts.list");

    it("keeps the legacy entries and an open kept-file copy, and brings back none of the records page it had read", async () => {
      state.deletedPage = { entries: [deletedEntry("Old")], nextCursor: null };
      state.lists.set(null, listed([NOTES], null, null));
      state.reads.set("k-notes", {
        kind: "text",
        text: "Remember the milk",
        truncated: false,
        size: 17,
      });
      await renderTile();
      await screen.findByRole("button", {
        name: "Preview deleted artifact Old",
      });

      // The layout changes with the answer, so the copy is opened after it.
      state.deletedSource = "legacy";
      await act(() =>
        queryClient.invalidateQueries({ predicate: isDeletedList }),
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: "Preview deleted artifact Old",
          }),
        ).toBeNull(),
      );
      const region = await findRegion();
      press(region, "Open copy of Notes.md");
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText("Remember the milk");

      state.failDeleted = true;
      await act(() =>
        queryClient.invalidateQueries({ predicate: isDeletedList }),
      );
      await screen.findByText("Couldn't load deleted artifacts.");

      expect(screen.getAllByText("Recovered plan").length).toBeGreaterThan(0);
      expect(
        screen.queryByRole("button", {
          name: "Preview deleted artifact Old",
          hidden: true,
        }),
      ).toBeNull();
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(
        screen.getByRole("region", { name: "Kept files", hidden: true }),
      ).toBe(region);
    });
  });
});
