import {
  settings,
  page,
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
  askForOtherBot,
  otherWindow,
  unsavedQuestion,
  answerUnsaved,
} from "./connector-trip-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  DISABLED_SLACK,
  NOT_CONNECTED_SLACK,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { tabNavigationController } from "@/lib/tab-navigation";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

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
});
