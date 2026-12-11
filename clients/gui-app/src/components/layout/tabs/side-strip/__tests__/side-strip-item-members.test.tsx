/**
 * The Activity view rebuilds every entry's `members` - a fresh array of fresh
 * rows - whenever any strip input moves. A row whose members draw the same
 * does not render again, so one tab's change renders that tab's row alone.
 *
 * The row is the real memoised `SideStripItem`; its subtree is cut at its
 * first hook, whose calls count the row's renders.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TAB_KINDS } from "@/stores/tabs/registry";
import type { HeaderTab } from "@/stores/tabs/types";
import { SideStripItem } from "../side-strip-item";
import type { SideStripItemProps } from "../side-strip-item-input";
import type { StripTabMember } from "../strip-sections";
import { HANDLERS } from "./strip-sections-fixture";

const rowRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/stores/tabs/use-header-tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/stores/tabs/use-header-tabs")>()),
  useAppearanceHeaderStripItem: () => {
    rowRenders.count += 1;
    return null;
  },
}));

afterEach(() => {
  cleanup();
  rowRenders.count = 0;
});

const TAB: HeaderTab = TAB_KINDS["sample-workspace"].build(null);

function idleMember(tab: HeaderTab): StripTabMember {
  return {
    tab,
    row: {
      section: "idle",
      agents: { turn: 0, background: 0, coverage: "covered" },
    },
  };
}

function needsYouMember(count: number): StripTabMember {
  return {
    tab: TAB,
    row: {
      section: "needs-you",
      reason: "approval",
      agentTitle: "Deploy agent",
      agentTitleKind: "agent",
      count,
      createdAt: 1_000,
    },
  };
}

function workingMember(turn: number): StripTabMember {
  return {
    tab: TAB,
    row: {
      section: "working",
      agents: { turn, background: 0, coverage: "covered" },
    },
  };
}

function propsOf(
  members: ReadonlyArray<StripTabMember>,
  isActive: boolean,
): SideStripItemProps {
  return {
    itemId: "item-1",
    stripIndex: 0,
    offset: 0,
    memberOffset: 0,
    isActive,
    dropIndicator: null,
    variant: "expanded",
    inBlock: false,
    lane: "idle",
    members,
    handlers: HANDLERS,
  };
}

describe("SideStripItem under rebuilt members", () => {
  it("does not render again for members rebuilt with the same tab and an equal row", () => {
    const view = render(
      <SideStripItem {...propsOf([idleMember(TAB)], false)} />,
    );
    view.rerender(<SideStripItem {...propsOf([idleMember(TAB)], false)} />);

    expect(rowRenders.count).toBe(1);
  });

  it("renders again when a member's row moves to another section", () => {
    const view = render(
      <SideStripItem {...propsOf([idleMember(TAB)], false)} />,
    );
    view.rerender(<SideStripItem {...propsOf([workingMember(1)], false)} />);

    expect(rowRenders.count).toBe(2);
  });

  it("renders again when a needs-you row's prompt count changes", () => {
    const view = render(
      <SideStripItem {...propsOf([needsYouMember(1)], false)} />,
    );
    view.rerender(<SideStripItem {...propsOf([needsYouMember(2)], false)} />);

    expect(rowRenders.count).toBe(2);
  });

  it("renders again when a working row's agents change", () => {
    const view = render(
      <SideStripItem {...propsOf([workingMember(1)], false)} />,
    );
    view.rerender(<SideStripItem {...propsOf([workingMember(2)], false)} />);

    expect(rowRenders.count).toBe(2);
  });

  it("renders again when a member's tab is replaced", () => {
    const view = render(
      <SideStripItem {...propsOf([idleMember(TAB)], false)} />,
    );
    view.rerender(
      <SideStripItem {...propsOf([idleMember({ ...TAB })], false)} />,
    );

    expect(rowRenders.count).toBe(2);
  });

  it("renders again when another prop changes beside equal members", () => {
    const view = render(
      <SideStripItem {...propsOf([idleMember(TAB)], false)} />,
    );
    view.rerender(<SideStripItem {...propsOf([idleMember(TAB)], true)} />);

    expect(rowRenders.count).toBe(2);
  });
});
