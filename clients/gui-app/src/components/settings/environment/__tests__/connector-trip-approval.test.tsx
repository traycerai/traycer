import {
  placement,
  settings,
  page,
  sentryRows,
  openBot,
  toTab,
  toSentry,
  connectButton,
  sentryRow,
  waitForSentryPage,
  windowShown,
  expectBackAsLeft,
  WAITING_LINE,
  connectOnEndedLink,
  answerRenewal,
} from "./connector-trip-support";
import { sentryServiceRow } from "./environment-connectors-plain-row-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DISABLED_SLACK } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { settingsEnvironmentListKey } from "@/hooks/environment/use-environment-list-query";
import { useAuthStore } from "@/stores/auth/auth-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { CONNECT_FAILED } from "../connector-refusal";
import {
  TEAM_TEST_VIEWER,
  teamEnvironmentList,
} from "./team-configuration-test-support";

describe("Sentry approvals and retries", () => {
  it("opens Sentry's page on a new press soon after the environments could not be read", async () => {
    placement.read = true;
    page.listFails = true;
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await bot.user.click(await connectButton());
    expect((await screen.findByRole("alert")).textContent).toContain(
      CONNECT_FAILED,
    );
    expect(windowShown()).toBe(true);

    page.listFails = false;
    await bot.user.click(await connectButton());

    await waitForSentryPage();
    expect(bot.runtime.opened).toHaveLength(1);
    expect(windowShown()).toBe(false);
  });

  it("opens Sentry's page soon after a list that had answered was refused", async () => {
    placement.read = true;
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);
    await connectButton();
    const { shareableTeams } = useAuthStore.getState();
    const list = {
      queryKey: settingsEnvironmentListKey(TEAM_TEST_VIEWER, shareableTeams),
      retry: false,
    };
    const { queryClient } = bot.harness;
    queryClient.setQueryData(list.queryKey, teamEnvironmentList("editor"));
    await queryClient
      .fetchQuery({
        ...list,
        queryFn: () =>
          Promise.reject(
            new HostRpcError({
              code: "UNAUTHORIZED",
              message: "Sign in again to manage settings.",
              requestId: "environment-list",
              method: "environment.list",
              fatalDetails: null,
            }),
          ),
      })
      .catch(() => undefined);
    expect(queryClient.getQueryState(list.queryKey)?.status).toBe("error");

    await bot.user.click(await connectButton());

    await waitForSentryPage();
    expect(bot.runtime.opened).toHaveLength(1);
    expect(windowShown()).toBe(false);
  });

  it("shows Sentry's row, and opens no page, when the admin link has ended", async () => {
    sentryRows.now = sentryServiceRow({
      status: "awaiting_approval",
      statusReason: "sentry_admin_link_ended",
      approval: {
        url: null,
        endsAt: new Date(Date.now() - 60_000).toISOString(),
        yours: true,
      },
      tools: null,
    });
    const bot = await openBot(DISABLED_SLACK);
    await toTab(bot.user, /^Profile/);
    const name = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Name",
    });
    fireEvent.change(name, { target: { value: name.value + " two" } });
    await toSentry(bot.user);

    await bot.user.click(await connectButton());

    await waitFor(() => expect(settings.getState().open).toBe(true));
    expect(sentryRow().textContent).toContain("The link has ended");
    expect(windowShown()).toBe(false);
    expect(bot.wire.prepares()).toHaveLength(0);
    expect(bot.runtime.opened).toHaveLength(0);

    act(() => settings.setState({ open: false }));
    await expectBackAsLeft(bot.user);
  });

  it("only says so when the admin has yet to answer the request", async () => {
    sentryRows.now = sentryServiceRow({
      status: "awaiting_approval",
      statusReason: "sentry_admin_requested",
      approval: {
        url: null,
        endsAt: new Date(Date.now() + 60_000).toISOString(),
        yours: true,
      },
      tools: null,
    });
    const bot = await openBot(DISABLED_SLACK);
    await toSentry(bot.user);

    await bot.user.click(await connectButton());

    expect(
      await screen.findByText("Waiting for a Sentry admin", { exact: false }),
    ).toBeTruthy();
    expect(settings.getState().open).toBe(false);
    expect(windowShown()).toBe(true);
    expect(bot.runtime.opened).toHaveLength(0);
  });

  it("comes back waiting for the admin once the new link's message is copied", async () => {
    const bot = await connectOnEndedLink();
    answerRenewal(bot);

    await bot.user.click(
      within(sentryRow()).getByRole("button", { name: "Copy new message" }),
    );

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    expect(
      await screen.findByText(WAITING_LINE, { exact: false }),
    ).toBeTruthy();
  });

  it("stays away when the copy is refused, and is back after the next one", async () => {
    const bot = await connectOnEndedLink();
    answerRenewal(bot);
    const refused = new DOMException("refused", "NotAllowedError");
    const write = vi
      .spyOn(navigator.clipboard, "write")
      .mockRejectedValueOnce(refused);
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValueOnce(refused);

    await bot.user.click(
      within(sentryRow()).getByRole("button", { name: "Copy new message" }),
    );
    const again = await within(sentryRow()).findByRole<HTMLButtonElement>(
      "button",
      { name: "Copy message" },
    );
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(windowShown()).toBe(false);
    expect(settings.getState().open).toBe(true);
    write.mockRestore();

    await bot.user.click(again);

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(
      await screen.findByText(WAITING_LINE, { exact: false }),
    ).toBeTruthy();
  });

  it("comes back connected when the service connects after its link ended", async () => {
    const bot = await connectOnEndedLink();

    sentryRows.now = sentryServiceRow({
      status: "connected",
      statusReason: null,
      approval: null,
      tools: null,
    });
    await act(() => bot.harness.queryClient.invalidateQueries());

    await waitFor(() => expect(windowShown()).toBe(true));
    expect(settings.getState().open).toBe(false);
    // Connected, so the new trigger's form opens.
    expect(
      await screen.findByRole("group", { name: "New Sentry trigger" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
