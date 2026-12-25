import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { TelegramChannelResponse } from "@traycer/protocol/environment/connector-telegram";
import {
  TELEGRAM_INSTALL_KEY,
  TELEGRAM_OPEN_LINK,
  createServer,
  opsOf,
  signIn,
  signOut,
  telegramConnected,
  telegramRead,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  DESKTOP_EDITOR,
  mountTelegram,
  type TelegramMounted,
  type TelegramOptions,
} from "@/components/task-bots/bot-channels/__tests__/telegram-test-mount";

const cloud = vi.hoisted(() => ({
  requests: [] as EnvironmentTransportRequest[],
  answer: { status: 200, text: "" } as EnvironmentTransportAnswer,
}));

vi.mock("@/hooks/environment/use-environment-cloud", async (importOriginal) => {
  const source = (): EnvironmentCloud => ({
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "token" },
    transport: (request) => {
      cloud.requests.push(request);
      return Promise.resolve(cloud.answer);
    },
    onOriginSignIn: () => true,
  });
  return {
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: () => source,
  };
});

const PERSON_LINK = "https://t.me/triage_bot?start=me";
const SCAN = "Scan to open it on your phone";
const DESKTOP_WIDTH = window.innerWidth;

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

beforeEach(() => {
  cloud.requests.length = 0;
  cloud.answer = { status: 200, text: JSON.stringify({ url: PERSON_LINK }) };
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
  setWidth(DESKTOP_WIDTH);
  vi.restoreAllMocks();
});

const CONNECTED = telegramRead(telegramConnected({}));
const OFF = telegramRead(telegramConnected({ enabled: false }));
const CANNOT_READ: TelegramChannelResponse = {
  ...CONNECTED,
  notices: [{ kind: "cannot_read_groups" }],
};

function rejoin(count: number): TelegramChannelResponse {
  return { ...CONNECTED, notices: [{ kind: "rejoin_groups", count }] };
}

interface Connected extends TelegramMounted {
  readonly server: Server;
  readonly user: UserEvent;
}

function mountConnected(
  telegram: TelegramChannelResponse,
  options: Partial<TelegramOptions>,
): Connected {
  const server = createServer({ telegram });
  const user = userEvent.setup();
  const view = mountTelegram(server, { ...DESKTOP_EDITOR, ...options });
  return { server, user, ...view };
}

/** The row, once it is drawn and whether Telegram is here is known. */
async function drawn(view: Connected): Promise<void> {
  await screen.findByRole("status");
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
}

function named(elements: readonly HTMLElement[]): string[] {
  return elements.map((element) =>
    (element.getAttribute("aria-label") ?? element.textContent).trim(),
  );
}

/** Every control of the row, as drawn. */
function controls(): string[] {
  return named(Array.from(document.body.querySelectorAll("button")));
}

async function openMore(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "More for Telegram" }));
}

async function menuItems(user: UserEvent): Promise<string[]> {
  await openMore(user);
  return named(screen.getAllByRole("menuitem"));
}

describe("a connected bot's row", () => {
  it("draws the handle, the way in, the switch and the rest in order", async () => {
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe("@triage_bot");
    expect(controls()).toEqual([
      "Telegram settings",
      "Open in Telegram",
      "Telegram",
      "More for Telegram",
    ]);
    expect(await menuItems(view.user)).toEqual([
      "Copy @triage_bot",
      "Copy bot link",
      "Add to a group",
      "Remove",
    ]);
  });

  it("moves Open in Telegram into the actions on a narrow screen", async () => {
    setWidth(390);
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    expect(
      screen.queryByRole("button", { name: "Open in Telegram" }),
    ).toBeNull();
    await openMore(view.user);

    const sheet = screen.getByRole("dialog");
    const actions = [
      "Open in Telegram",
      "Copy @triage_bot",
      "Copy bot link",
      "Add to a group",
      "Remove",
    ];
    expect(
      named(within(sheet).getAllByRole("button")).filter((name) =>
        actions.includes(name),
      ),
    ).toEqual(actions);
  });

  it("keeps only the switch and Remove once switched off", async () => {
    const view = mountConnected(OFF, {});
    await drawn(view);

    expect(controls()).toEqual(["Telegram", "More for Telegram"]);
    expect(await menuItems(view.user)).toEqual([
      "Copy @triage_bot",
      "Copy bot link",
      "Remove",
    ]);
  });

  it("shows only the handle and Open in Telegram without edit access", async () => {
    const view = mountConnected(
      { ...CONNECTED, canEdit: false },
      {
        canEdit: false,
      },
    );
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe("@triage_bot");
    expect(controls()).toEqual(["Open in Telegram"]);
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it.each([
    [
      "on",
      CONNECTED,
      ["Telegram", "More for Telegram"],
      ["Copy @triage_bot", "Copy bot link", "Remove"],
    ],
    [
      "off",
      OFF,
      ["More for Telegram"],
      ["Copy @triage_bot", "Copy bot link", "Remove"],
    ],
  ])(
    "offers only stopping it when it is %s and the computer is gone",
    async (_name, telegram, row, items) => {
      const view = mountConnected(telegram, { removalsOnly: true });
      await drawn(view);

      expect(controls()).toEqual(row);
      expect(await menuItems(view.user)).toEqual(items);
    },
  );

  it("opens what the bot answers, and whom, from its name", async () => {
    const view = mountConnected(CONNECTED, {});
    view.server.state.people = [
      {
        person: "p1",
        displayName: "Dana Reyes",
        username: null,
        answer: "yes",
        answeredAt: null,
      },
    ];
    await drawn(view);

    await view.user.click(
      screen.getByRole("button", { name: "Telegram settings" }),
    );

    const panel = screen.getByRole("dialog", { name: "Telegram" });
    expect(
      within(panel).getByText("Mentions, direct messages, replies"),
    ).not.toBeNull();
    expect(within(panel).getByText("Who can message")).not.toBeNull();
    expect(await within(panel).findByText("Dana Reyes")).not.toBeNull();
  });
});

describe("getting into Telegram", () => {
  it("asks for the person's link once for two presses in one frame, and opens it where Telegram is installed", async () => {
    const view = mountConnected(CONNECTED, { installed: true });
    await drawn(view);

    const open = screen.getByRole("button", { name: "Open in Telegram" });
    act(() => {
      open.click();
      open.click();
    });

    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).not.toEqual([]),
    );
    await waitFor(() => expect(view.queryClient.isMutating()).toBe(0));
    expect(view.runnerHost.openedExternalLinks).toEqual([PERSON_LINK]);
    expect(cloud.requests.map((request) => request.body)).toEqual([
      { installKey: TELEGRAM_INSTALL_KEY },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the person's own link to scan where it isn't", async () => {
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    await view.user.click(
      screen.getByRole("button", { name: "Open in Telegram" }),
    );

    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(cloud.requests).toHaveLength(1);
    expect(view.runnerHost.openedExternalLinks).toEqual([]);
  });

  it("closes the panel and says so when the link is refused", async () => {
    cloud.answer = { status: 500, text: "{}" };
    const error = vi.spyOn(toast, "error");
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    await view.user.click(
      screen.getByRole("button", { name: "Open in Telegram" }),
    );

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("Couldn’t open Telegram. Try again."),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("copies the handle and the bot's link without asking for a person link", async () => {
    const view = mountConnected(CONNECTED, {});
    await drawn(view);

    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Copy bot link" }),
    );
    expect(await navigator.clipboard.readText()).toBe(TELEGRAM_OPEN_LINK);
    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Copy @triage_bot" }),
    );
    expect(await navigator.clipboard.readText()).toBe("@triage_bot");

    expect(cloud.requests).toEqual([]);
  });

  async function addToGroup(view: Connected) {
    await drawn(view);
    await openMore(view.user);
    await view.user.click(
      screen.getByRole("menuitem", { name: "Add to a group" }),
    );
  }

  it("opens the group picker where Telegram is installed", async () => {
    const view = mountConnected(CONNECTED, { installed: true });

    await addToGroup(view);

    await waitFor(() =>
      expect(view.runnerHost.openedExternalLinks).toEqual([
        "https://t.me/triage_bot?startgroup=true",
      ]),
    );
  });

  it("shows the group picker's code where Telegram isn't installed", async () => {
    const view = mountConnected(CONNECTED, {});

    await addToGroup(view);

    expect(await screen.findByRole("img", { name: SCAN })).not.toBeNull();
    expect(view.runnerHost.openedExternalLinks).toEqual([]);
  });
});

describe("what the bot's groups need", () => {
  it("offers to turn group reading on, with no switch and no panel", async () => {
    const view = mountConnected(CANNOT_READ, {});
    await drawn(view);

    expect(screen.getByRole("status").textContent).toBe("Can’t read groups.");
    expect(controls()).toEqual(["Turn on", "More for Telegram"]);
    await view.user.click(screen.getByRole("button", { name: "Turn on" }));

    await waitFor(() =>
      expect(opsOf(view.server, "telegram.enable-groups")).toHaveLength(1),
    );
  });

  it.each([
    [3, "Add it again to its 3 groups."],
    [1, "Add it again to its group."],
  ])(
    "asks to be added again to %i group(s), with no switch and no panel",
    async (count, words) => {
      const view = mountConnected(rejoin(count), { installed: true });
      await drawn(view);

      expect(screen.getByRole("status").textContent).toBe(words);
      expect(controls()).toEqual(["Add to a group", "More for Telegram"]);
      await view.user.click(
        screen.getByRole("button", { name: "Add to a group" }),
      );

      await waitFor(() =>
        expect(view.runnerHost.openedExternalLinks).toEqual([
          "https://t.me/triage_bot?startgroup=true",
        ]),
      );
    },
  );
});

describe("removing", () => {
  const STAYS = "It stays in your Telegram until you delete it there.";

  async function askToRemove(view: Connected) {
    await drawn(view);
    await openMore(view.user);
    await view.user.click(screen.getByRole("menuitem", { name: "Remove" }));
    return screen.findByRole("dialog", {
      name: "Remove Telegram from Triage Bot?",
    });
  }

  it.each([
    [[], `@triage_bot stops answering. ${STAYS}`],
    [["Launch"], `@triage_bot stops answering and leaves Launch. ${STAYS}`],
    [
      ["Launch", "Support"],
      `@triage_bot stops answering and leaves Launch and Support. ${STAYS}`,
    ],
    [
      ["A", "B", "C", "D"],
      `@triage_bot stops answering and leaves A, B and 2 more. ${STAYS}`,
    ],
  ])("says what removal does for groups %j", async (groups, words) => {
    const view = mountConnected(
      telegramRead(telegramConnected({ groups })),
      {},
    );

    const dialog = await askToRemove(view);

    expect(within(dialog).getByText(words)).not.toBeNull();
    expect(opsOf(view.server, "telegram.remove")).toEqual([]);
  });

  it("takes the row away on confirming, before the answer", async () => {
    const gate = Promise.withResolvers<void>();
    const view = mountConnected(CONNECTED, {});
    view.server.state.telegramWriteGate = gate.promise;
    const dialog = await askToRemove(view);

    await view.user.click(
      within(dialog).getByRole("button", { name: "Remove" }),
    );

    expect(screen.queryByRole("status")).toBeNull();
    await waitFor(() =>
      expect(opsOf(view.server, "telegram.remove")).toHaveLength(1),
    );
    await act(async () => {
      gate.resolve();
      await gate.promise;
    });
  });
});
