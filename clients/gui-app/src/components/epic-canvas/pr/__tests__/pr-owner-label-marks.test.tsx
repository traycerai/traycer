/**
 * The chat marks on a PR's owners: the plain label, the chips (openable, and
 * unopenable when no host is known) and the rows of the overflow list wear the
 * bot's saved mascot, the thread mark or the worker mark; a row of a chat the
 * task has no mark for keeps the agent icon. The task, its projection and the
 * mark deciders are the real ones; only opening a tile is stubbed.
 */
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import {
  PrOwnerBadges,
  PrOwnerLabel,
} from "@/components/epic-canvas/pr/pr-owner-label";
import {
  chatProjection,
  coolAllEpics,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  BOT_ID,
  BOT_MARK,
  expectSavedLook,
  markChats,
  markCounts,
  MARK_HOST_ID,
  NO_MARK,
  THREAD_ID,
  THREAD_MARK,
  warmTask,
  WORKER_ID,
  WORKER_MARK,
  type MarkCounts,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { MarkTask } from "@/components/task-bots/__tests__/chat-mark-task";
import { TooltipProvider } from "@/components/ui/tooltip";

const EPIC_ID = "epic-pr-owner-marks";
const ORPHAN_ID = "orphan-chat";
const FILLER_ID = "filler-chat";

afterEach(() => {
  cleanup();
  coolAllEpics();
});

function owner(ownerId: string): PrOwnerRef {
  return { ownerId, ownerKind: "chat" };
}

const MARKED: ReadonlyArray<readonly [string, string, MarkCounts]> = [
  ["a bot", BOT_ID, BOT_MARK],
  ["a thread", THREAD_ID, THREAD_MARK],
  ["a worker", WORKER_ID, WORKER_MARK],
];

/**
 * The task's three chats plus two whose parent the task has not shown, which
 * wear no mark.
 */
function renderIn(hostId: string | null, ui: ReactNode): HTMLElement {
  const handle = warmTask(EPIC_ID, [
    ...markChats(hostId),
    chatProjection(ORPHAN_ID, {
      title: "Orphan chat",
      parentId: "not-in-the-task",
      hostId,
    }),
    chatProjection(FILLER_ID, {
      title: "Filler chat",
      parentId: "not-in-the-task",
      hostId,
    }),
  ]);
  return render(
    <TooltipProvider>
      <MarkTask handle={handle}>{ui}</MarkTask>
    </TooltipProvider>,
  ).container;
}

describe("PrOwnerLabel", () => {
  it.each(MARKED)("leads %s's title with its mark", (_name, id, mark) => {
    const root = renderIn(
      MARK_HOST_ID,
      <PrOwnerLabel owner={owner(id)} className={undefined} />,
    );

    expect(markCounts(root)).toEqual(mark);
  });

  it("draws the bot's saved look", () => {
    expectSavedLook(
      renderIn(
        MARK_HOST_ID,
        <PrOwnerLabel owner={owner(BOT_ID)} className={undefined} />,
      ),
      12,
    );
  });

  it("draws no mark for an owner the task no longer holds", () => {
    const root = renderIn(
      MARK_HOST_ID,
      <PrOwnerLabel owner={owner("deleted-chat")} className={undefined} />,
    );

    expect(markCounts(root)).toEqual(NO_MARK);
    expect(root.textContent).toBe("Removed agent");
  });
});

function badges(owners: readonly PrOwnerRef[], fallback: string | null) {
  return (
    <PrOwnerBadges
      owners={owners}
      epicId={EPIC_ID}
      fallbackHostId={fallback}
      className={undefined}
    />
  );
}

describe("PrOwnerBadges chips", () => {
  it.each(MARKED)(
    "lead an openable chip of %s with its mark",
    (_name, id, mark) => {
      renderIn(MARK_HOST_ID, badges([owner(id)], null));

      expect(markCounts(screen.getByTestId("pr-owner-badge"))).toEqual(mark);
    },
  );

  it("draw the bot's saved look on an openable chip", () => {
    renderIn(MARK_HOST_ID, badges([owner(BOT_ID)], null));

    expectSavedLook(screen.getByTestId("pr-owner-badge"), 12);
  });

  it.each(MARKED)(
    "lead the unopenable text of %s, whose host is unknown, with its mark",
    (_name, id, mark) => {
      renderIn(null, badges([owner(id)], null));

      expect(screen.queryByTestId("pr-owner-badge")).toBeNull();
      expect(markCounts(screen.getByTestId("pr-owner-unopenable"))).toEqual(
        mark,
      );
    },
  );
});

describe("PrOwnerBadges overflow rows", () => {
  const OWNERS = [
    owner(BOT_ID),
    owner(THREAD_ID),
    owner(WORKER_ID),
    owner(ORPHAN_ID),
    owner(FILLER_ID),
  ];

  function openOverflow(
    hostId: string | null,
    fallback: string | null,
  ): HTMLElement {
    renderIn(hostId, badges(OWNERS, fallback));
    fireEvent.click(screen.getByTestId("pr-owner-overflow"));
    return screen.getByTestId("pr-owner-overflow-list");
  }

  it("lead each openable row with its chat's mark, and the agent icon where there is none", () => {
    const list = openOverflow(MARK_HOST_ID, null);
    const rows = list.querySelectorAll<HTMLElement>(
      '[data-testid="pr-owner-row"]',
    );
    const byLabel = (label: string): HTMLElement => {
      const row = [...rows].find((candidate) =>
        candidate.getAttribute("aria-label")?.startsWith(`Open ${label}`),
      );
      if (row === undefined) throw new Error(`no row for ${label}`);
      return row;
    };

    expect(markCounts(byLabel("Release helper"))).toEqual(BOT_MARK);
    expectSavedLook(byLabel("Release helper"), 14);
    expect(markCounts(byLabel("Changelog thread"))).toEqual(THREAD_MARK);
    expect(markCounts(byLabel("Test fixer"))).toEqual(WORKER_MARK);
    const orphan = byLabel("Orphan chat");
    expect(markCounts(orphan)).toEqual(NO_MARK);
    expect(orphan.querySelector("svg")).not.toBeNull();
  });

  it("lead each unopenable row with its chat's mark", () => {
    const list = openOverflow(null, null);
    const rows = list.querySelectorAll<HTMLElement>(
      '[data-testid="pr-owner-row-unopenable"]',
    );

    expect(rows.length).toBeGreaterThan(0);
    const marks = [...rows].map((row) => markCounts(row));
    expect(marks).toContainEqual(BOT_MARK);
    expect(marks).toContainEqual(THREAD_MARK);
    expect(marks).toContainEqual(WORKER_MARK);
    expect(marks).toContainEqual(NO_MARK);
  });
});
