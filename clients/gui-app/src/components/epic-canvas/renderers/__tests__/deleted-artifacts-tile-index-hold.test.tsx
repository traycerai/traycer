/**
 * The Deleted tile of a paged task while its index is held: the computer
 * withdraws `standing` in the same authority epoch, so the active index
 * session goes and the displayed one stays.
 */
import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { DeletedArtifactsTile } from "@/components/epic-canvas/renderers/deleted-artifacts-tile";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  createAttestedIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { makeDeletedArtifactsTileRef } from "@/stores/epics/canvas/tile-schema/deleted-artifacts-tile";

const EPIC_ID = "epic-deleted-hold";
const TAB_ID = "tab-deleted-hold";
const HOST_ID = "host-a";

interface Entry {
  readonly artifactId: string;
  readonly deleteId: string;
  readonly deletedAt: number;
  readonly title: string;
  readonly kind: "spec";
}

/** The computer the tile asks: its Deleted pages, and what it was asked. */
const host = vi.hoisted(() => ({
  pages: new Map<
    string | null,
    { entries: unknown[]; nextCursor: string | null }
  >(),
  listCursors: [] as Array<string | null>,
  onList: null as ((cursor: string | null) => void) | null,
  onRevive: null as (() => void) | null,
  /** While set, a first-page read is not answered until it settles. */
  holdFirstPage: null as Promise<void> | null,
}));

const hostClient = vi.hoisted(() => {
  const send = (
    method: string,
    params: { readonly cursor?: string | null },
  ): Promise<unknown> => {
    if (method === "epic.deletedArtifacts.list") {
      const cursor = params.cursor ?? null;
      host.listCursors.push(cursor);
      host.onList?.(cursor);
      const answered =
        cursor === null ? (host.holdFirstPage ?? Promise.resolve()) : null;
      return (answered ?? Promise.resolve()).then(() => ({
        source: "records",
        ...host.pages.get(cursor),
      }));
    }
    // A restore stays unanswered, so its button stays pending.
    if (method === "epic.deletedArtifacts.revive") {
      host.onRevive?.();
      return new Promise(() => undefined);
    }
    return Promise.resolve({
      source: "records",
      kind: "unavailable",
      reason: "notStored",
    });
  };
  return {
    getActiveHostId: () => "host-a",
    getRequestContextUserId: () => "user-a",
    request: send,
    requestWithSignal: send,
  };
});

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => hostClient,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-a",
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => true,
}));

const entry = (title: string, minutesAgo: number): Entry => ({
  artifactId: `artifact-${title}`,
  deleteId: `delete-${title}`,
  deletedAt: 1_700_000_000_000 - minutesAgo * 60_000,
  title,
  kind: "spec",
});

const NEWEST = entry("Newest", 1);
const OLDER = entry("Older", 2);
const FRESH = entry("Fresh", 3);

let rig: IndexLaneRig;

/**
 * Mounts the tile only once the index session is published, so no read is
 * made off the lane before the case starts.
 */
function Tile(): ReactNode {
  const active = useArtifactIndexSession();
  const displayed = useArtifactIndexDisplaySession();
  let index = "none";
  if (active !== null) index = "active";
  else if (displayed !== null) index = "held";
  const [mounted, setMounted] = useState(false);
  if (!mounted && active !== null) setMounted(true);
  return (
    <>
      <output data-testid="index-state">{index}</output>
      {mounted ? (
        <PaneVisibilityContext value>
          <TabBodySelectedContext value>
            <DeletedArtifactsTile
              node={makeDeletedArtifactsTileRef(EPIC_ID, HOST_ID)}
            />
          </TabBodySelectedContext>
        </PaneVisibilityContext>
      ) : null}
    </>
  );
}

const indexState = (): string => screen.getByTestId("index-state").textContent;

const previewName = /^Preview deleted artifact /;
const listedTitles = (): string[] =>
  screen
    .getAllByRole("button", { name: previewName })
    .map((button) =>
      (button.getAttribute("aria-label") ?? "").replace(previewName, ""),
    );
const preview = (title: string): HTMLElement =>
  screen.getByRole("button", { name: `Preview deleted artifact ${title}` });
const findPreview = (title: string): Promise<HTMLElement> =>
  screen.findByRole("button", { name: `Preview deleted artifact ${title}` });

function restoreButton(title: string): HTMLButtonElement {
  const row = preview(title).parentElement;
  if (row === null) throw new Error(`no row for ${title}`);
  return within(row).getByRole<HTMLButtonElement>("button", {
    name: /Restore artifact/,
  });
}

const loadMoreButton = (): HTMLButtonElement =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Load more" });

/** The preview pane still names `title`. */
function expectPreviewOf(title: string): void {
  const pane = screen.getByRole("region", { name: "Deleted artifact preview" });
  expect(within(pane).getByText(title)).toBeTruthy();
}

/** Ask before the act that causes it. */
function nextList(): Promise<string | null> {
  return new Promise((resolve) => {
    host.onList = (cursor) => {
      host.onList = null;
      resolve(cursor);
    };
  });
}

/**
 * Both pages on screen, the second page's entry selected and its restore
 * out, with the computer's later reads counted from here.
 */
async function openTwoPages(): Promise<void> {
  host.pages.set(null, { entries: [NEWEST], nextCursor: "after-newest" });
  host.pages.set("after-newest", {
    entries: [OLDER],
    nextCursor: "after-older",
  });
  render(
    <rig.Wrapper>
      <Tile />
    </rig.Wrapper>,
  );
  await findPreview("Newest");
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  await findPreview("Older");
  fireEvent.click(preview("Older"));
  const revived = new Promise<void>((resolve) => {
    host.onRevive = resolve;
  });
  await act(async () => {
    fireEvent.click(restoreButton("Older"));
    await revived;
  });
  await waitFor(() => expect(restoreButton("Older").disabled).toBe(true));
  expect(indexState()).toBe("active");
  expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
  expect(restoreButton("Newest").disabled).toBe(false);
  expect(loadMoreButton().disabled).toBe(false);
  expect(host.listCursors).toEqual([null, "after-newest"]);
  host.listCursors = [];
}

beforeEach(() => {
  host.pages = new Map();
  host.listCursors = [];
  host.onList = null;
  host.onRevive = null;
  host.holdFirstPage = null;
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.deletedArtifacts.list": { major: 2, minor: 0 },
    "epic.deletedArtifacts.read": { major: 1, minor: 0 },
    "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
  });
  rig = createAttestedIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID });
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  rig.queryClient.clear();
  resetNegotiatedManifests();
});

describe("the Deleted tile while a paged task's index is held", () => {
  it("keeps its pages, preview and pending restore with its controls inactive, and refreshes on the next deletions cue", async () => {
    await openTwoPages();

    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });

    expect(indexState()).toBe("held");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
    expectPreviewOf("Older");
    expect(restoreButton("Older").disabled).toBe(true);
    expect(restoreButton("Newest").disabled).toBe(true);
    expect(loadMoreButton().disabled).toBe(true);
    await act(async () => {
      fireEvent.click(preview("Newest"));
      fireEvent.click(loadMoreButton());
      await Promise.resolve();
    });
    expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
    expectPreviewOf("Older");
    expect(host.listCursors).toEqual([]);

    await act(async () => {
      rig.lane.setIndexConfirmed(true);
      await Promise.resolve();
    });

    // Nothing was deleted or restored, so the pages are still current.
    expect(indexState()).toBe("active");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(preview("Older").getAttribute("aria-pressed")).toBe("true");
    expect(restoreButton("Older").disabled).toBe(true);
    expect(restoreButton("Newest").disabled).toBe(false);
    expect(loadMoreButton().disabled).toBe(false);
    expect(host.listCursors).toEqual([]);

    host.pages.set(null, { entries: [FRESH], nextCursor: null });
    const reread = nextList();
    await act(async () => {
      rig.lane.touchDeletions();
      await reread;
    });
    await findPreview("Fresh");

    expect(listedTitles()).toEqual(["Fresh"]);
    expect(host.listCursors).toEqual([null]);
  });

  it("reads nothing for a deletions cue stated during the hold, and reads once when the index returns", async () => {
    await openTwoPages();
    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });

    host.pages.set(null, { entries: [FRESH], nextCursor: null });
    await act(async () => {
      rig.lane.touchDeletions();
      await Promise.resolve();
    });

    expect(indexState()).toBe("held");
    expect(listedTitles()).toEqual(["Newest", "Older"]);
    expect(host.listCursors).toEqual([]);

    const reread = nextList();
    await act(async () => {
      rig.lane.setIndexConfirmed(true);
      await reread;
    });
    await findPreview("Fresh");

    expect(listedTitles()).toEqual(["Fresh"]);
    expect(host.listCursors).toEqual([null]);
  });

  it("draws none of the pages it held while another epoch's first page is unanswered", async () => {
    await openTwoPages();
    await act(async () => {
      rig.lane.setIndexConfirmed(false);
      await Promise.resolve();
    });
    host.pages.set(null, { entries: [FRESH], nextCursor: null });
    const answer = Promise.withResolvers<void>();
    host.holdFirstPage = answer.promise;

    const reread = nextList();
    await act(async () => {
      rig.lane.changeAuthorityEpoch("epoch-2");
      await reread;
    });

    expect(indexState()).toBe("none");
    expect(host.listCursors).toEqual([null]);
    expect(screen.queryAllByRole("button", { name: previewName })).toEqual([]);
    expect(
      screen.queryAllByRole("button", { name: /Restore artifact/ }),
    ).toEqual([]);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.queryByText(NEWEST.title)).toBeNull();
    expect(screen.queryByText(OLDER.title)).toBeNull();

    await act(async () => {
      answer.resolve();
      await answer.promise;
    });
    await findPreview("Fresh");

    expect(listedTitles()).toEqual(["Fresh"]);
    expect(host.listCursors).toEqual([null]);
  });
});
