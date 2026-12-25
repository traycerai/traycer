/**
 * The real pane opener over a task read through the index lane: the Artifacts
 * page shows the serving computer's title hits in its order, and the opener's
 * root search never drops one of them. Only the Artifacts category is mounted;
 * its page is the real `useArtifactsOpenerItems`, asked of the fake computer.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";
import {
  resetOpenerFixture,
  searchInput,
  spies,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

const EPIC_ID = "epic-opener-artifacts";
const TAB_ID = "tab-opener-artifacts";
const GROUP_ID = "group-opener-artifacts";
const DEBOUNCE_MS = 150;

const hostClientFor = vi.hoisted(() => ({
  current: null as
    | import("@traycer-clients/shared/host-client/host-client").HostClient<
        import("@/lib/host").HostRpcRegistry
      >
    | null,
}));

vi.mock("@/lib/commands/actions", async (importOriginal) => {
  const { spies } = await import("./pane-opener-test-fixture");
  return {
    ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
    openTileIntoTargetGroup: (args: OpenTileArgs) =>
      spies.openTileIntoTargetGroup(args),
  };
});
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));
vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));
vi.mock("@/components/command-palette/command-palette-context", async () => {
  const { stubRouter } = await import("./pane-opener-test-fixture");
  return { useCommandPaletteRouter: () => stubRouter };
});
// The real Artifacts category alone: every other category reads host data this
// suite does not serve.
vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> =>
      readSyncItems(openSource.getItems(ctx)).filter(
        (item) => item.id === "open:category:artifacts",
      ),
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClientFor.current,
  useOptionalHostClientForHostId: () => hostClientFor.current,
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

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";

let rig: IndexLaneRig;

function mountOpener() {
  return render(
    <PaneOpener epicId={EPIC_ID} tabId={TAB_ID} groupId={GROUP_ID} active />,
    { wrapper: rig.Wrapper },
  );
}

async function settle(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function typeQuery(query: string): Promise<void> {
  fireEvent.change(searchInput(), { target: { value: query } });
  await settle(DEBOUNCE_MS);
  await settle(0);
}

function optionNames(): string[] {
  return screen.queryAllByRole("option").map((option) => option.textContent);
}

/** The root search's rows, each shown as its category and title. */
function rootRowTitles(): string[] {
  return optionNames().map((name) => name.replace(/^Artifacts →/, ""));
}

function hit(id: string, title: string) {
  return { artifact: entryOf(id, { title }).artifact, ancestors: [] };
}

// Decomposed `e` + U+0301: the computer matches by NFC, the palette's scorer
// does not normalize, so a composed query finds these titles on one side only.
const DECOMPOSED_CAFE = "Café";
const COMPOSED_QUERY = "café";

describe("the pane opener over a task read through the index lane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    hostClientFor.current = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    hostClientFor.current = null;
    resetPaneOpenerFocusForTests();
    resetOpenerFixture();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe("the Artifacts page", () => {
    it("lists the computer's hits in its order, not the palette's", async () => {
      // The palette's scorer ranks "Delta notes alpha" above "Alpha" for this query.
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: [
          hit("spec-exact", "Alpha"),
          hit("spec-notes", "Delta notes alpha"),
        ],
        nextCursor: null,
      });
      mountOpener();
      await settle(0);
      fireEvent.click(screen.getByRole("option", { name: /Artifacts/ }));
      await settle(0);

      await typeQuery("alpha");

      expect(optionNames()).toEqual(["Alpha", "Delta notes alpha"]);
    });
  });

  describe("the truncation row", () => {
    const TRUNCATION_ROW = "Showing first 50 - type to filter";

    function answerWithFullPage(titlePrefix: string): void {
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: Array.from({ length: 50 }, (_, index) =>
          hit(`spec-${String(index)}`, `${titlePrefix} ${String(index)}`),
        ),
        nextCursor: "more",
      });
    }

    it("cannot be chosen on the Artifacts page", async () => {
      answerWithFullPage("Filter notes");
      mountOpener();
      await settle(0);
      fireEvent.click(screen.getByRole("option", { name: /Artifacts/ }));
      await settle(0);
      await typeQuery("filter");

      const row = screen.getByRole("option", { name: TRUNCATION_ROW });
      expect(row.getAttribute("aria-disabled")).toBe("true");

      fireEvent.click(row);

      expect(spies.openTileIntoTargetGroup).not.toHaveBeenCalled();
    });

    it("is left out of the root search, which still shows the hits", async () => {
      answerWithFullPage("Filter notes");
      mountOpener();
      await settle(0);

      await typeQuery("filter");

      expect(rootRowTitles()).toContain("Filter notes 0");
      expect(rootRowTitles()).not.toContain(TRUNCATION_ROW);
    });
  });

  describe("root search", () => {
    function answerWithDecomposedTitles(titles: readonly string[]): void {
      rig.questions.answer("searchTitles", {
        kind: "answer",
        hits: titles.map((title, index) => hit(`spec-${String(index)}`, title)),
        nextCursor: null,
      });
    }

    it("keeps a lane hit the palette's scorer does not match", async () => {
      answerWithDecomposedTitles([`${DECOMPOSED_CAFE} menu`]);
      mountOpener();
      await settle(0);

      await typeQuery(COMPOSED_QUERY);

      expect(rootRowTitles()).toContain(`${DECOMPOSED_CAFE} menu`);
    });

    it("keeps the computer's order among lane hits the scorer ranks alike", async () => {
      answerWithDecomposedTitles([
        `${DECOMPOSED_CAFE} zeta`,
        `${DECOMPOSED_CAFE} alpha`,
      ]);
      mountOpener();
      await settle(0);

      await typeQuery(COMPOSED_QUERY);

      expect(rootRowTitles()).toEqual([
        `${DECOMPOSED_CAFE} zeta`,
        `${DECOMPOSED_CAFE} alpha`,
      ]);
    });

    it("gives no place to hits kept from the previous query while the next is answered", async () => {
      answerWithDecomposedTitles([`${DECOMPOSED_CAFE} menu`]);
      mountOpener();
      await settle(0);
      await typeQuery(COMPOSED_QUERY);
      expect(rootRowTitles()).toContain(`${DECOMPOSED_CAFE} menu`);

      rig.questions.holdNext("searchTitles");
      await typeQuery(`${COMPOSED_QUERY} x`);

      expect(rootRowTitles()).not.toContain(`${DECOMPOSED_CAFE} menu`);
    });
  });
});
