import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  SkillStoreShell,
  byBot,
  byPerson,
  closeModeSelect,
  findListRow,
  historyVersion,
  listedSkill,
  minutesAgo,
  logEntry,
  mountSidebarCount,
  mountSkillsPage,
  needsApprovalRowButton,
  openModeSelect,
  unmountSkillsPage,
  waitingChange,
  type ListedSkill,
  openNeedsApproval,
  openSourcesTab,
} from "./skill-store-test-support";
import { deletion, skillLine } from "./history-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(() => {
  unmountSkillsPage();
  vi.useRealTimers();
});

/** The reader of the changes waiting reads every environment again once its last round is this old. */
const THREE_MINUTES_MS = 3 * 60 * 1000;

function skillWaiting(
  skillId: string,
  waiting: number,
  reviewer: boolean,
): ListedSkill {
  return listedSkill({
    skillId,
    reviewer,
    waiting: Array.from({ length: waiting }, (_, index) =>
      waitingChange({ version: `${skillId}-w${String(index)}`, name: skillId }),
    ),
  });
}

describe("the sidebar's number beside Skills", () => {
  it("counts unique waiting skills this person reviews (deduplicating multiple waiting changes on one skill), and none they do not", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("mine-a", 2, true),
      skillWaiting("mine-b", 1, true),
      skillWaiting("not-mine", 4, false),
    ]);

    mountSidebarCount(shell);

    expect(await screen.findByText("2")).toBeTruthy();
    expect(screen.getByText("waiting")).toBeTruthy();
  });

  it("counts unique waiting skills in the active environment only, which is Personal with a computer picked", async () => {
    const shell = new SkillStoreShell();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("own-notes", 2, true),
      skillWaiting("own-second", 1, true),
    ]);
    shell.skillsIn.set(ENVIRONMENT_ID, [skillWaiting("team-notes", 1, true)]);

    mountSidebarCount(shell);

    const count = await screen.findByTestId("settings-skills-waiting-count");
    expect(count.textContent).toBe("2 waiting");
    expect(tooltipTextNear(count)).toBe("Changes waiting for you to decide.");

    act(() => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("settings-skills-waiting-count").textContent,
      ).toBe("1 waiting");
    });

    act(() => {
      useSettingsEnvironmentPickStore.getState().setPick({
        kind: "local",
        hostId: "host-local",
        hostName: "Local Mac",
      });
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("settings-skills-waiting-count").textContent,
      ).toBe("2 waiting");
    });
  });

  it("shows no number to a person who reviews none of what waits", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [skillWaiting("not-mine", 4, false)];

    const harness = mountSidebarCount(shell);

    await waitFor(() => {
      expect(shell.callsTo("list")).toHaveLength(2);
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(screen.queryByText("waiting")).toBeNull();
  });

  it("takes the number away when the last change is settled elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const shell = new SkillStoreShell();
    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("mine", 1, true),
    ]);
    mountSidebarCount(shell);
    expect(await screen.findByText("1")).toBeTruthy();

    shell.skillsIn.set(PERSONAL_ENVIRONMENT_ID, [
      skillWaiting("mine", 0, true),
    ]);
    await vi.advanceTimersByTimeAsync(THREE_MINUTES_MS + 1_000);

    await waitFor(() => {
      expect(screen.queryByText("waiting")).toBeNull();
    });
  });
});

describe("every word on the page", () => {
  /** What a person can read in what is on screen: its text and the names of its controls. */
  function wordsOnScreen(): string {
    const names = Array.from(document.querySelectorAll("[aria-label]")).map(
      (element) => element.getAttribute("aria-label") ?? "",
    );
    return [document.body.textContent, ...names].join("\n");
  }

  /** The Needs approval row button for `name`. */
  async function reviewButtonOf(name: string): Promise<HTMLElement> {
    const strip = await openNeedsApproval();
    return needsApprovalRowButton(strip, name, false);
  }

  it("never says environment, binding, placeholder, or the action verbs Freeze/Unfreeze/Unfrozen, in the list, a skill, its modes, its history, a review, a failure, History or Sources", async () => {
    const shell = new SkillStoreShell();
    shell.skills = [
      listedSkill({
        skillId: "notes",
        mode: "supervised",
        waiting: [
          waitingChange({ version: "w1", name: "notes", by: byBot("Scribe") }),
          waitingChange({ version: "w2", name: "notes" }),
        ],
      }),
      {
        skillId: "fresh",
        owner: { kind: "team", name: "Acme" },
        mode: "supervised",
        reviewer: true,
        shared: null,
        inUse: null,
        waiting: [waitingChange({ version: "w-new", name: "fresh" })],
      },
    ];
    shell.log = [
      logEntry({
        at: minutesAgo(5),
        by: byPerson("Dana"),
        lines: [
          skillLine(
            "gone",
            deletion("g-v1", {
              state: "open",
              base: "g-gone",
              version: "g-v1",
            }),
          ),
        ],
      }),
    ];
    for (const version of ["notes-v1", "w1", "w2", "w-new"])
      shell.addVersion(version, { "SKILL.md": `# ${version}\n` }, {});
    shell.histories.set("notes", [historyVersion({ version: "notes-v1" })]);
    shell.onWrite = () => ({ status: 500, body: { code: "x" } });
    mountSkillsPage(shell, "team", "admin");
    const user = userEvent.setup();
    const seen: string[] = [];

    seen.push(wordsOnScreen());
    await user.click(await findListRow("notes"));
    let dialog = await screen.findByRole("dialog");
    seen.push(wordsOnScreen());
    openModeSelect(dialog);
    seen.push(wordsOnScreen());
    closeModeSelect();
    await user.click(within(dialog).getByRole("tab", { name: "History" }));
    await within(dialog).findByText("Current");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(await reviewButtonOf("notes"));
    dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Yours");
    seen.push(wordsOnScreen());
    const accept = await waitFor(() => {
      const found = within(dialog).getByRole("button", {
        name: "Approve Scribe's",
      });
      if (found.hasAttribute("disabled")) throw new Error("Accept is off");
      return found;
    });
    await user.click(accept);
    await screen.findByText("Couldn't approve the change.");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(await reviewButtonOf("fresh"));
    dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Mode");
    seen.push(wordsOnScreen());
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("tab", { name: /^History/ }));
    await screen.findByText("gone");
    seen.push(wordsOnScreen());
    await openSourcesTab();
    seen.push(wordsOnScreen());

    for (const words of seen) {
      expect(words).not.toMatch(/environment|binding|placeholder/i);
      expect(words).not.toMatch(/\b(?:freeze|unfreeze|unfrozen)\b/i);
    }
  });
});
