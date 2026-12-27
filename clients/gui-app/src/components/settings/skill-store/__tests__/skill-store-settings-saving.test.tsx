import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, describe, expect, it } from "vitest";
import {
  NEW_FROM_AGENTS,
  NEW_FROM_TRAYCER,
  NO_ANSWER,
  TRAYCER_SOURCE,
  agentsSwitch,
  isDisabled,
  isOn,
  isSpinning,
  newFrom,
  openSources,
  pick,
  picker,
  settingsSent,
  sourceRow,
  REFUSED,
  HANDLE,
  reach,
  teamShell,
} from "./skill-settings-test-support";
import {
  findNotice,
  noticeIsShown,
  PICKER_NAME,
  unmountSkillsPage,
} from "./skill-store-test-support";

afterEach(unmountSkillsPage);

/** Picks "only some" in the open "Who gets it", with these tasks and bots. */
async function pickOnly(
  user: UserEvent,
  boxes: readonly string[],
): Promise<void> {
  const panel = await screen.findByRole("dialog", { name: PICKER_NAME });
  await user.click(
    within(panel).getByRole("radio", { name: "Only some tasks and bots" }),
  );
  for (const box of boxes)
    await user.click(await within(panel).findByRole("checkbox", { name: box }));
  await user.click(within(panel).getByRole("button", { name: "Apply" }));
}

describe("a change on Sources while it is slow, and when it fails", () => {
  interface Setting {
    readonly control: string;
    readonly at: () => HTMLElement;
    /** Where it says that it is saving. */
    readonly region: () => HTMLElement;
    readonly press: (user: UserEvent) => Promise<void>;
    readonly shows: () => string;
    readonly before: string;
    readonly picked: string;
    readonly failure: string;
  }

  const SETTINGS: readonly Setting[] = [
    {
      control: "the switch",
      at: agentsSwitch,
      region: () => agentsSwitch().closest("div") ?? document.body,
      press: (user) => user.click(agentsSwitch()),
      shows: () => (isOn(agentsSwitch()) ? "on" : "off"),
      before: "on",
      picked: "off",
      failure: "Couldn't stop agents from adding and editing skills.",
    },
    {
      control: "how agents' new skills start",
      at: () => picker(NEW_FROM_AGENTS),
      region: () => sourceRow("Made here"),
      press: (user) => pick(user, NEW_FROM_AGENTS, "Supervised"),
      shows: () => picker(NEW_FROM_AGENTS).textContent,
      before: "Self-evolving",
      picked: "Supervised",
      failure: "Couldn't change how new skills start.",
    },
    {
      control: "how a repository's later skills start",
      at: () => picker(newFrom(HANDLE)),
      region: () => sourceRow(HANDLE),
      press: (user) =>
        pick(user, newFrom(HANDLE), "Off until you turn them on"),
      shows: () => picker(newFrom(HANDLE)).textContent,
      before: "Auto-update",
      picked: "off until you turn them on",
      failure: "Couldn't change how new skills start.",
    },
    {
      control: "Traycer's later skills",
      at: () => picker(NEW_FROM_TRAYCER),
      region: () => sourceRow(TRAYCER_SOURCE),
      press: (user) => pick(user, NEW_FROM_TRAYCER, "Off until"),
      shows: () => picker(NEW_FROM_TRAYCER).textContent,
      before: "used right away",
      picked: "off until you turn them on",
      failure: "Couldn't change how new skills start.",
    },
    {
      control: "who gets a repository's later skills",
      at: reach,
      region: () => sourceRow(HANDLE),
      press: async (user) => {
        await user.click(reach());
        await pickOnly(user, ["Release bot"]);
      },
      shows: () =>
        reach().textContent.includes("Release bot") ? "the bot" : "everyone",
      before: "everyone",
      picked: "the bot",
      failure: "Couldn't change who gets new skills.",
    },
  ];

  it.each(SETTINGS)(
    "shows the pick on $control while it saves, keeps the keyboard there, and puts it back with why it failed",
    async ({ at, region, press, shows, before, picked, failure }) => {
      const shell = teamShell();
      await openSources(shell, "admin");
      const user = userEvent.setup();
      const release = shell.hold("settings");
      shell.failing.set("settings", REFUSED);
      expect(shows()).toBe(before);

      await press(user);

      await waitFor(() => {
        expect(shows()).toBe(picked);
      });
      expect(isSpinning(region())).toBe(true);
      expect(document.activeElement).toBe(at());
      expect(isDisabled(at())).toBe(false);

      release();

      const notice = await findNotice(failure);
      expect(
        within(notice).getByText("Only an admin can do this."),
      ).toBeTruthy();
      await waitFor(() => {
        expect(shows()).toBe(before);
        expect(isSpinning(region())).toBe(false);
      });
    },
  );

  it.each(SETTINGS)(
    "keeps the pick on $control and says nothing where the change arrived and only its answer was lost",
    async ({ region, press, shows, picked, failure }) => {
      const shell = teamShell();
      const { harness } = await openSources(shell, "admin");
      const user = userEvent.setup();
      shell.losing.add("settings");

      await press(user);

      await waitFor(() => {
        expect(shell.callsTo("settings")).not.toEqual([]);
        expect(harness.queryClient.isMutating()).toBe(0);
      });
      expect(shows()).toBe(picked);
      expect(isSpinning(region())).toBe(false);
      // A notice of this case's own, drawn after any the change raised.
      act(() => {
        toast.info("after the change");
      });
      await findNotice("after the change");
      expect(noticeIsShown(failure)).toBe(false);
    },
  );

  it.each(SETTINGS)(
    "shows the pick on $control where it was saved and the lists can't be read again",
    async ({ press, shows, picked }) => {
      const shell = teamShell();
      const { harness } = await openSources(shell, "admin");
      const user = userEvent.setup();
      // The change is answered; from here on neither list can be read.
      shell.failing.set("list", NO_ANSWER);
      shell.failing.set("repository/list", NO_ANSWER);

      await press(user);

      await waitFor(() => {
        expect(shell.callsTo("settings")).not.toEqual([]);
        expect(harness.queryClient.isMutating()).toBe(0);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(shows()).toBe(picked);
    },
  );

  it("sends two quick picks one after the other, and the last one holds", async () => {
    const shell = teamShell();
    const release = shell.hold("settings");
    await openSources(shell, "admin");
    const user = userEvent.setup();

    await pick(user, NEW_FROM_AGENTS, "Supervised");
    await pick(user, NEW_FROM_AGENTS, "Self-evolving");
    // The second waits for the first.
    expect(settingsSent(shell)).toEqual([
      { setting: "new_skills", start: { as: "supervised" } },
    ]);
    release();

    await waitFor(() => {
      expect(settingsSent(shell)).toHaveLength(2);
    });
    await waitFor(() => {
      expect(shell.newSkillsMode).toBe("self_evolving");
    });
    expect(picker(NEW_FROM_AGENTS).textContent).toBe("Self-evolving");
  });
});
