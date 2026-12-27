import {
  EPIC,
  BOT,
  OTHER_BOT,
  RELEASE_BOT,
  settings,
  page,
  stored,
  type OpenedBot,
  pickInSettings,
  openBot,
  toTab,
  toSentry,
  connectButton,
  sentryRow,
  waitForSentryPage,
  connectFromBot,
  windowShown,
  browserReturns,
  expectBackAsLeft,
  slackAdds,
  askForOtherBot,
  otherWindow,
  unsavedQuestion,
  answerUnsaved,
} from "./connector-trip-support";
import { taskHandle } from "./bot-over-settings-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  DISABLED_SLACK,
  NOT_CONNECTED_SLACK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { HOST_ID } from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { ALERTS } from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import { handleHostIds } from "@/lib/registries/epic-session-registry";
import { tabNavigationController } from "@/lib/tab-navigation";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { connectorNamed } from "./connector-list-test-support";
import { TEAM_TEST_VIEWER } from "./team-configuration-test-support";

describe("Settings while a bot is connecting", () => {
  it("still opens Slack's own view over the window", async () => {
    const bot = await openBot(NOT_CONNECTED_SLACK);
    await toTab(bot.user, /^Channels/);

    await bot.user.click(
      await screen.findByRole("button", { name: "Add to Slack" }),
    );

    expect(await screen.findByTestId("connector-settings-visit")).toBeTruthy();
    expect(settings.getState().open).toBe(false);
  });

  it.each([
    {
      did: "moved to another Settings section",
      act: () => useSettingsSectionStore.setState({ section: "providers" }),
    },
    {
      did: "typed in Settings",
      act: () => {
        fireEvent.input(screen.getByRole("searchbox"), {
          target: { value: "s" },
        });
        fireEvent.input(screen.getByRole("searchbox"), {
          target: { value: "" },
        });
      },
    },
  ])(
    "leaves Settings open when the trip ends after the person $did",
    async (moved) => {
      const before = useSettingsSectionStore.getState().section;
      const bot = await connectFromBot();
      act(() => {
        moved.act();
      });

      browserReturns(bot, "connected");

      await waitFor(() =>
        expect(sentryRow().textContent).toContain("Connected"),
      );
      await act(() => Promise.resolve());
      expect(settings.getState().open).toBe(true);
      expect(windowShown()).toBe(false);

      act(() => {
        settings.setState({ open: false });
        useSettingsSectionStore.setState({ section: before });
      });
      await expectBackAsLeft(bot.user);
    },
  );

  it.each(["Cancel", "Discard"])(
    "comes back to ask about unsaved text when another bot is asked for: %s",
    async (answer) => {
      const bot = await connectFromBot();

      askForOtherBot();
      await answerUnsaved(bot.user, answer);

      await waitFor(() => expect(unsavedQuestion()).toBeNull());
      if (answer === "Cancel") {
        expect(otherWindow()).toBeNull();
        await expectBackAsLeft(bot.user);
      } else {
        await waitFor(() => expect(otherWindow()).not.toBeNull());
        expect(windowShown()).toBe(false);
      }
    },
  );

  it("opens another bot asked for while aside when nothing is unsaved", async () => {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);

    askForOtherBot();

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(unsavedQuestion()).toBeNull();
  });

  it("closes Settings after connecting while a parked dialog is on the page", async () => {
    // A phone: Settings is its own page, and its side menu waits, inert.
    setSystemTabModalApi({
      active: null,
      openSettings: (request) => {
        settings.setState({ open: true });
        request.onShown?.();
      },
      openHistory: () => undefined,
      close: () => undefined,
      setSection: () => undefined,
      isOverlayActive: () => false,
    });
    const goTask = vi
      .spyOn(tabNavigationController, "activate")
      .mockImplementation(() => {
        settings.setState({ open: false });
        return true;
      });
    const parked = document.createElement("div");
    parked.setAttribute("role", "dialog");
    parked.setAttribute("inert", "");
    document.body.append(parked);
    onTestFinished(() => {
      parked.remove();
      goTask.mockRestore();
    });
    const bot = await connectFromBot();

    browserReturns(bot, "connected");

    await expectBackAsLeft(bot.user);
  });

  it("brings a Settings left behind forward to ask about unsaved text", async () => {
    page.openedFrom = "settings";
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Profile/);
    const name = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Name",
    });
    fireEvent.change(name, { target: { value: name.value + " two" } });
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    expect(windowShown()).toBe(false);
    act(() => settings.setState({ open: "behind" }));

    askForOtherBot();

    await waitFor(() => expect(unsavedQuestion()).not.toBeNull());
    expect(settings.getState().open).toBe(true);
  });

  it("keeps Edit and Add a bot enabled in Settings while a window is aside", async () => {
    page.listsBot = true;
    await connectFromBot();

    for (const name of ["Edit Release Bot", "Add a bot"])
      expect(
        screen.getByRole("button", { name }).getAttribute("aria-disabled"),
      ).toBeNull();
  });

  it("opens a bot picked in Settings over Settings after Discard", async () => {
    const bot = await connectFromBot();
    // A task held for Settings is held on the computer the fixture makes ready.
    handleHostIds.set(taskHandle(), HOST_ID);

    act(() => pickInSettings(OTHER_BOT, "Release Bot"));
    await answerUnsaved(bot.user, "Discard");
    act(bot.readChats);

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(true);
    expect(useBotSettingsDialogStore.getState().target?.holderId).toBeDefined();
  });

  /** Leaves the window aside with nothing unsaved. */
  async function connectWithNothingTyped(): Promise<OpenedBot> {
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    await waitForSentryPage();
    return bot;
  }

  async function pickForSlack(user: UserEvent, name: string): Promise<void> {
    await user.click(screen.getByRole("button", { name: "Add bot to Slack" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  }

  it("opens a bot picked for Slack in its task, adding it, when nothing is unsaved", async () => {
    page.offersSlack = true;
    const bot = await connectWithNothingTyped();

    await pickForSlack(bot.user, "Release Bot");

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    expect(unsavedQuestion()).toBeNull();
    await waitFor(() => expect(slackAdds(bot)).toEqual([OTHER_BOT]));
  });

  it("asks about unsaved text before a bot picked for Slack opens", async () => {
    page.offersSlack = true;
    const bot = await connectFromBot();

    await pickForSlack(bot.user, "Release Bot");
    await answerUnsaved(bot.user, "Discard");

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    await waitFor(() => expect(slackAdds(bot)).toEqual([OTHER_BOT]));
  });

  it("starts the Slack add for the bot whose own window is aside", async () => {
    page.offersSlack = true;
    const bot = await connectWithNothingTyped();

    await pickForSlack(bot.user, "Triage Bot");

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    await waitFor(() => expect(slackAdds(bot)).toEqual([BOT]));
  });

  it("opens a bot picked for a webhook in its task, adding one, when nothing is unsaved", async () => {
    const bot = await connectWithNothingTyped();
    act(() => {
      warmTask(EPIC, [
        chatProjection(OTHER_BOT, {
          title: RELEASE_BOT.title,
          userId: TEAM_TEST_VIEWER,
          hostId: "host-a",
          chatKind: "bot",
        }),
      ]).store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: true,
        permissionRole: "owner",
      });
    });

    const webhook = await waitFor(() => connectorNamed("Webhook"));
    await bot.user.click(within(webhook).getByRole("button"));
    const list = await screen.findByRole("dialog", {
      name: "Which bot should get the webhook?",
    });
    await bot.user.click(
      within(list).getByRole("button", { name: /Release Bot/u }),
    );

    await waitFor(() => expect(otherWindow()).not.toBeNull());
    expect(settings.getState().open).toBe(false);
    expect(
      await screen.findByRole("textbox", { name: "What to do" }),
    ).toBeTruthy();
  });

  it("lets go of the other bot's row on Keep editing over a webhook's text", async () => {
    stored.webhooks = [ALERTS];
    const release = vi.fn();
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    const connect = await connectButton();
    const row = await screen.findByRole("region", { name: "Alerts" });
    await bot.user.click(within(row).getByRole("button", { name: "Alerts" }));
    fireEvent.change(within(row).getByRole("textbox", { name: "What to do" }), {
      target: { value: "Half typed" },
    });
    await bot.user.click(connect);
    await waitForSentryPage();

    act(() => openBotSettings(EPIC, OTHER_BOT, null, release));
    const question = await screen.findByRole("dialog", {
      name: "Discard changes?",
    });
    expect(release).not.toHaveBeenCalled();
    await bot.user.click(
      within(question).getByRole("button", { name: "Keep editing" }),
    );

    await waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(windowShown()).toBe(true);
    expect(otherWindow()).toBeNull();
  });
});

/** GitHub's page is open from Channels, and then Sentry's, from Triggers. */
