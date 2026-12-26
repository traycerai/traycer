import "../../../../../__tests__/test-browser-apis";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REVIEW_BOT,
  TYPING_PAUSE_MS,
  openSkillAndPanel,
  paneOf,
  rowsIn,
  setupUser,
  shellWithSkill,
  skillAppliedTo,
  teamSkill,
} from "./skill-store-applies-to-test-support";
import {
  appliesToButton,
  mountSkillsPage,
  unmountSkillsPage,
  type SkillStoreShell,
} from "./skill-store-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

/** Searches the panel for `words`, and waits until that search has been sent. */
async function sendSearch(
  shell: SkillStoreShell,
  panel: HTMLElement,
  words: string,
): Promise<void> {
  fireEvent.change(within(panel).getByRole("searchbox"), {
    target: { value: words },
  });
  await vi.advanceTimersByTimeAsync(TYPING_PAUSE_MS);
  await waitFor(() => {
    expect(shell.callsTo("places").at(-1)?.body.query).toBe(words);
  });
}

/** Each search the panel has sent: what was searched, and the page asked for. */
function searchesSent(shell: SkillStoreShell): readonly unknown[] {
  return shell.callsTo("places").map(({ body }) => [body.query, body.cursor]);
}

describe("the panel's list while a search is on its way", () => {
  const EVERY_ROW = ["[ ] Roadmap", "[ ] Release bot", "[ ] Review bot"];
  const EVERY_ROW_UNDER_REVIEW_BOT = [
    "Code review",
    "[x] Review bot",
    "[ ] Roadmap",
    "[ ] Release bot",
  ];

  /** The panel of a skill all of Acme has, so no task or bot stands on top. */
  async function openPanelWithNothingOnTop(
    shell: SkillStoreShell,
  ): Promise<{ readonly user: UserEvent; readonly panel: HTMLElement }> {
    mountSkillsPage(shell, "team", "admin");
    const user = setupUser();
    const panel = await openSkillAndPanel(user, "notes", "All of Acme");
    return { user, panel };
  }

  /** The panel of a skill only Review bot has, which stands on top, once loaded. */
  async function openPanelWithReviewBotOnTop(
    shell: SkillStoreShell,
  ): Promise<{ readonly panel: HTMLElement }> {
    mountSkillsPage(shell, "team", "admin");
    const panel = await openSkillAndPanel(
      setupUser(),
      "notes",
      "Only Review bot",
    );
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    return { panel };
  }

  it("says Loading… until the first answer of an opening, and shows no rows of the opening before", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    shell.placesPageSize = 3;
    const answerFirst = shell.hold("places");
    const { user, panel } = await openPanelWithNothingOnTop(shell);
    expect(rowsIn(panel)).toEqual([]);
    expect(within(panel).getByText("Loading…")).toBeTruthy();

    answerFirst();
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    expect(within(panel).queryByText("Loading…")).toBeNull();

    // Closed with the next page on its way: an unfinished read is what could
    // outlive the panel with rows in it.
    shell.hold("places");
    fireEvent.scroll(paneOf(panel));
    await waitFor(() => {
      expect(searchesSent(shell)).toEqual([
        ["", null],
        ["", "3"],
      ]);
    });
    await user.click(within(panel).getByRole("button", { name: "Cancel" }));
    const dialog = screen.getByRole("dialog", { name: "notes" });
    await user.click(appliesToButton(dialog, "All of Acme"));
    const again = await screen.findByRole("dialog", { name: "Applies to" });

    expect(rowsIn(again)).toEqual([]);
    expect(within(again).getByText("Loading…")).toBeTruthy();
  });

  it("keeps the rows of the search before, their list and the focus in it until the answer, then starts a new list", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    shell.placesPageSize = 3;
    const { panel } = await openPanelWithNothingOnTop(shell);
    const box = await within(panel).findByRole("checkbox", { name: "Roadmap" });
    const before = paneOf(panel);
    const answer = shell.hold("places");
    box.focus();

    await sendSearch(shell, panel, "review");

    expect(document.activeElement).toBe(box);
    expect(rowsIn(panel)).toEqual(["[ ] Roadmap", "[ ] Release bot"]);
    expect(within(panel).queryByText("Loading…")).toBeNull();
    expect(paneOf(panel)).toBe(before);
    fireEvent.scroll(before);
    expect(searchesSent(shell)).toEqual([
      ["", null],
      ["review", null],
    ]);

    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["[ ] Review bot"]);
    });
    // A new element starts at its top, however far the one before was scrolled.
    expect(paneOf(panel)).not.toBe(before);
  });

  it("keeps the rows on top, with the others, until a typed search is answered", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([{ ...REVIEW_BOT, taskName: "Code review" }]),
    );
    const { panel } = await openPanelWithReviewBotOnTop(shell);
    const answer = shell.hold("places");

    await sendSearch(shell, panel, "road");

    expect(rowsIn(panel)).toEqual(EVERY_ROW_UNDER_REVIEW_BOT);

    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["[ ] Roadmap"]);
    });
  });

  it("keeps a cleared search's rows until the whole list is there, or says Loading… where it had none", async () => {
    const shell = shellWithSkill(
      skillAppliedTo([{ ...REVIEW_BOT, taskName: "Code review" }]),
    );
    const { panel } = await openPanelWithReviewBotOnTop(shell);
    await sendSearch(shell, panel, "road");
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["[ ] Roadmap"]);
    });
    let answer = shell.hold("places");

    await sendSearch(shell, panel, "");

    expect(rowsIn(panel)).toEqual(["[ ] Roadmap"]);
    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(EVERY_ROW_UNDER_REVIEW_BOT);
    });

    await sendSearch(shell, panel, "roadx");
    await within(panel).findByText("No matches");
    answer = shell.hold("places");

    await sendSearch(shell, panel, "");

    expect(within(panel).getByText("Loading…")).toBeTruthy();
    expect(rowsIn(panel)).toEqual([]);
    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(EVERY_ROW_UNDER_REVIEW_BOT);
    });
  });

  it("says Loading…, not No matches, for the search after one that found nothing", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { panel } = await openPanelWithNothingOnTop(shell);
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    await sendSearch(shell, panel, "releasex");
    await within(panel).findByText("No matches");
    const answer = shell.hold("places");

    await sendSearch(shell, panel, "release");

    expect(within(panel).getByText("Loading…")).toBeTruthy();
    expect(within(panel).queryByText("No matches")).toBeNull();

    answer();
    await within(panel).findByRole("checkbox", { name: "Release bot" });
    expect(within(panel).queryByText("Loading…")).toBeNull();
  });

  it("drops the rows when a search fails, says Loading… on Retry, and keeps the last answered rows for the next search", async () => {
    const shell = shellWithSkill(teamSkill({ skillId: "notes" }));
    const { user, panel } = await openPanelWithNothingOnTop(shell);
    await within(panel).findByRole("checkbox", { name: "Roadmap" });
    let answer = shell.hold("places");
    await sendSearch(shell, panel, "release");
    expect(rowsIn(panel)).toEqual(EVERY_ROW);

    shell.failing.set("places", { kind: "no_response" });
    answer();
    await within(panel).findByText("Couldn't load.");
    expect(rowsIn(panel)).toEqual([]);

    answer = shell.hold("places");
    await user.click(within(panel).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(shell.callsTo("places")).toHaveLength(3);
    });
    expect(within(panel).getByText("Loading…")).toBeTruthy();
    expect(rowsIn(panel)).toEqual([]);

    // The Retry fails as well, and another search is typed.
    answer();
    await within(panel).findByText("Couldn't load.");
    shell.failing.delete("places");
    answer = shell.hold("places");
    await sendSearch(shell, panel, "review");
    expect(rowsIn(panel)).toEqual(EVERY_ROW);

    answer();
    await waitFor(() => {
      expect(rowsIn(panel)).toEqual(["[ ] Review bot"]);
    });
  });
});
