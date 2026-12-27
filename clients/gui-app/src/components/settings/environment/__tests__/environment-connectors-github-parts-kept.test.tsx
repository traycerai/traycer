import { setupConnectorUser } from "@/__tests__/connector-user";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { isTile } from "./connector-list-test-support";
import {
  GITHUB_ACCOUNT_PATHS,
  DENIED_LINE,
  accountItem,
  environmentARead,
  json,
} from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_AWAITING_RESULT,
  githubAccount,
  githubConnectedResult,
} from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
} from "./connector-return-runtime-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  LIST_TITLE,
  CONNECTED,
  OTHER,
  SWITCH,
  refused,
  mount,
  type Page,
  github,
  tab,
  openPart,
  press,
  list,
  pressTile,
  leaveForGithub,
  answerClaim,
  openAccountList,
  LIT,
  leaveFromRow,
  expectNoTripLeft,
} from "./environment-connectors-github-parts-support";

describe("the highlight of a row that was just connected", () => {
  it("does not play when the list of a connected GitHub is closed", async () => {
    await mount([CONNECTED], true);
    await openAccountList();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(list()).toBeNull());
    expect(github().classList).not.toContain("connector-row-connected");
  });

  it.each([
    { which: "first", held: [], account: CONNECTED },
    { which: "second", held: [CONNECTED], account: OTHER },
  ])(
    "plays when a trip connects the $which account",
    async ({ held, account }) => {
      const page =
        held.length === 0 ? await mount([], false) : await leaveFromRow();
      if (held.length === 0) await leaveForGithub(page);
      page.world.accounts = [...held, account];

      await answerClaim(page, githubConnectedResult(account));

      await waitFor(() => expect(github().classList).toContain(LIT));
    },
  );

  it("plays once: not again after a search or a change of part", async () => {
    const page = await mount([], false);
    await leaveForGithub(page);
    page.world.accounts = [CONNECTED];
    await answerClaim(page, githubConnectedResult(CONNECTED));
    await waitFor(() => expect(github().classList).toContain(LIT));

    // jsdom has no AnimationEvent, so React listens for the prefixed name.
    fireEvent(github(), new Event("webkitAnimationEnd", { bubbles: true }));

    expect(github().classList).not.toContain(LIT);
    const search = screen.getByRole("searchbox", { name: "Search connectors" });
    await userEvent.type(search, "linear");
    await userEvent.clear(search);
    press("Add a connector");
    press("Your connectors");
    await settled(page.harness);
    expect(github().classList).not.toContain(LIT);
  });

  it("plays when an account is connected from the list", async () => {
    const page = await mount([CONNECTED], true);
    page.harness.cloudResponses.set(
      `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
      () => {
        page.world.accounts = [CONNECTED, OTHER];
        return json(200, githubConnectedResult(OTHER));
      },
    );
    const accounts = await openAccountList();

    await setupConnectorUser().click(
      await within(accounts).findByRole("button", {
        name: "Connect octo-other",
      }),
    );

    await waitFor(() =>
      expect(github().classList).toContain("connector-row-connected"),
    );
  });
});

/** What a browser does as its window gets the focus back. */
function focusedAgain(): void {
  act(() => {
    document.activeElement?.dispatchEvent(
      new FocusEvent("focusin", { bubbles: true }),
    );
  });
}

/** A press on a tab as a browser makes it: the tab has the focus after it. */
async function pressWithFocus(
  name: "Your connectors" | "Add a connector",
): Promise<void> {
  await setupConnectorUser().click(tab(name));
  expect(document.activeElement).toBe(tab(name));
}

/** A trip is under way and the person has gone to "Add a connector". */
async function awayOnAdd(accounts: GithubConnectorAccount[]): Promise<Page> {
  const page = await mount(accounts, false);
  if (accounts.length === 0) await leaveForGithub(page);
  else {
    await setupConnectorUser().click(
      within(github()).getByRole("button", { name: "More for GitHub" }),
    );
    await setupConnectorUser().click(
      screen.getByRole("menuitem", { name: "Use another account" }),
    );
    await waitFor(() => expect(page.runtime.opened).toHaveLength(1));
    await settled(page.harness);
  }
  await pressWithFocus("Add a connector");
  return page;
}

async function connectedOnTheTrip(page: Page): Promise<void> {
  page.world.accounts = [CONNECTED];
  await answerClaim(page, githubConnectedResult(CONNECTED));
  await waitFor(() => expect(openPart()).toBe("yours"));
}

/** The focus is on a tab or on GitHub's row, and not on nothing. */
function expectFocusHeld(): Promise<void> {
  return waitFor(() => {
    const active = document.activeElement;
    expect(
      active?.getAttribute("role") === "tab" || github().contains(active),
    ).toBe(true);
  });
}

describe("a key on the list's switch", () => {
  it.each([
    { key: "ArrowRight", from: "Your connectors", part: "add" },
    { key: "End", from: "Your connectors", part: "add" },
    { key: "ArrowLeft", from: "Add a connector", part: "yours" },
    { key: "Home", from: "Add a connector", part: "yours" },
    { key: "PageUp", from: "Add a connector", part: "yours" },
    { key: "PageDown", from: "Your connectors", part: "add" },
  ] as const)(
    "$key opens the part it moves to",
    async ({ key, from, part }) => {
      await mount([], false);
      press(from);

      fireEvent.keyDown(tab(from), { key });

      expect(openPart()).toBe(part);
    },
  );
});

describe("the part GitHub opened", () => {
  it.each([
    {
      after: "the question about another user is answered",
      accounts: [],
      run: async (page: Page) => {
        await answerClaim(page, SWITCH);
        const question = await screen.findByRole("dialog", {
          name: "Switch GitHub user to hubot?",
        });
        page.world.accounts = [CONNECTED];
        page.server.attempt = (call) =>
          wireEnvelope(call, githubConnectedResult(CONNECTED), WIRE_PHASE_ID);
        await setupConnectorUser().click(
          within(question).getByRole("button", { name: "Switch" }),
        );
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await settled(page.harness);
      },
    },
    {
      after: "the list of accounts is closed beside a connected one",
      accounts: [CONNECTED],
      run: async (page: Page) => {
        await answerClaim(page, { kind: "github-accounts" });
        await screen.findByRole("dialog", { name: LIST_TITLE });
        await userEvent.keyboard("{Escape}");
        await waitFor(() => expect(list()).toBeNull());
        await settled(page.harness);
      },
    },
    {
      after: "the account connects and the window has the focus again",
      accounts: [],
      run: async (page: Page) => {
        await connectedOnTheTrip(page);
        focusedAgain();
      },
    },
  ])("stays open after $after", async (row) => {
    const page = await awayOnAdd(row.accounts);

    await row.run(page);

    await expectFocusHeld();
    // The window may have left the focus on the closed part's tab.
    focusedAgain();
    expect(openPart()).toBe("yours");
  });

  it.each([
    {
      closed: "the list of accounts is closed",
      answer: { kind: "github-accounts" },
      close: async () => {
        await screen.findByRole("dialog", { name: LIST_TITLE });
        await userEvent.keyboard("{Escape}");
      },
    },
    {
      closed: "the person keeps the GitHub user they have",
      answer: SWITCH,
      close: async () => {
        const question = await screen.findByRole("dialog", {
          name: "Switch GitHub user to hubot?",
        });
        await setupConnectorUser().click(
          within(question).getByRole("button", { name: "Keep octocat" }),
        );
      },
    },
  ])(
    "goes back to Add a connector once $closed with nothing connected",
    async ({ answer, close }) => {
      const page = await awayOnAdd([]);
      await answerClaim(page, answer);
      await waitFor(() => expect(openPart()).toBe("yours"));
      page.server.attempt = () => null;

      await close();

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(page.harness);
      await waitFor(() => expect(openPart()).toBe("add"));
      await expectFocusHeld();
    },
  );

  it("leaves the focus in the search field", async () => {
    const page = await awayOnAdd([]);
    const search = screen.getByRole("searchbox", { name: "Search connectors" });
    act(() => search.focus());

    await connectedOnTheTrip(page);

    expect(document.activeElement).toBe(search);
  });

  it("stays on Add a connector though the other tab still has the focus", async () => {
    const page = await mount([], false);
    await leaveForGithub(page);
    await pressWithFocus("Your connectors");

    // A click that moves no focus, so the tab keeps it as the row goes.
    fireEvent.click(within(github()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(openPart()).toBe("add"));
    expect(document.activeElement).toBe(tab("Your connectors"));
    focusedAgain();

    expect(openPart()).toBe("add");
  });
});

describe("the highlight where nothing new is connected", () => {
  it.each([
    {
      after: "the person's cancel",
      run: async (page: Page) => {
        await setupConnectorUser().click(
          within(github()).getByRole("button", { name: "Cancel" }),
        );
        await expectNoTripLeft(page);
      },
    },
    {
      after: "a cancel on GitHub",
      run: async (page: Page) => {
        await answerClaim(page, refused("connector_access_denied"));
        await within(github()).findByText(DENIED_LINE);
      },
    },
    {
      after: "the way back to the list of accounts",
      run: async (page: Page) => {
        await answerClaim(page, { kind: "github-accounts" });
        await screen.findByRole("dialog", { name: LIST_TITLE });
      },
    },
    {
      after: "a request sent to an owner",
      run: async (page: Page) => {
        page.world.accounts = [
          CONNECTED,
          githubAccount(2, {
            status: "awaiting_approval",
            statusReason: "github_install_requested",
          }),
        ];
        await answerClaim(page, GITHUB_AWAITING_RESULT);
        await expectNoTripLeft(page);
        accountItem(github(), "octo-2");
      },
    },
  ])("stays dark after $after", async ({ run }) => {
    const page = await leaveFromRow();

    await run(page);

    expect(github().classList).not.toContain(LIT);
  });

  it("stays dark after a direct Connect that is refused", async () => {
    const page = await mount([CONNECTED], true);
    page.harness.cloudResponses.set(
      `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
      () => json(409, { code: "github_owner_required" }),
    );
    const accounts = await openAccountList();

    await setupConnectorUser().click(
      await within(accounts).findByRole("button", {
        name: "Connect octo-other",
      }),
    );
    await within(github()).findByText(/Only an owner can connect it/);
    await settled(page.harness);

    expect(github().classList).not.toContain(LIT);
  });
});

/** Fails the services read, waits until that is in, then lets it work again. */
async function failThenRecover(page: Page): Promise<void> {
  const path = `GET ${CONNECTOR_SERVICES_PATH}`;
  const good = page.harness.cloudResponses.get(path);
  if (good === undefined) throw new Error("The services have no answer.");
  const reread = () =>
    act(() =>
      page.harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );
  page.harness.cloudResponses.set(path, () => json(503, {}));
  await reread();
  await waitFor(
    () => expect(environmentARead(page.harness).state.status).toBe("error"),
    { timeout: 4_000 },
  );
  await settled(page.harness);
  page.harness.cloudResponses.set(path, good);
  await reread();
  await settled(page.harness);
}

function category(name: string): HTMLElement {
  return screen.getByRole("button", { name, hidden: true });
}

describe("a read of the services that fails while GitHub is being connected", () => {
  it.each([
    {
      by: "a trip",
      knownUser: false,
      begin: leaveForGithub,
    },
    {
      by: "the open list of accounts",
      knownUser: true,
      begin: async () => {
        await pressTile();
        await screen.findByRole("dialog", { name: LIST_TITLE });
      },
    },
  ])(
    "moves neither the part nor the category, begun by $by",
    async ({ knownUser, begin }) => {
      const page = await mount([], knownUser);
      await begin(page);
      press("Add a connector");
      fireEvent.click(category("Productivity"));

      await failThenRecover(page);

      expect(openPart()).toBe("add");
      expect(category("Productivity").getAttribute("aria-pressed")).toBe(
        "true",
      );
    },
  );
});

/**
 * The list of accounts over a trip, opened by coming back with no answer, after
 * the person chose a category.
 */
async function listOverTrip(): Promise<Page> {
  const page = await mount([], true);
  await pressTile();
  await setupConnectorUser().click(
    await within(
      await screen.findByRole("dialog", { name: LIST_TITLE }),
    ).findByRole("button", { name: "Install on another account" }),
  );
  await waitFor(() => expect(page.runtime.opened).toHaveLength(1));
  await settled(page.harness);
  press("Add a connector");
  fireEvent.click(category("Productivity"));
  fireEvent.focus(window);
  await screen.findByRole("dialog", { name: LIST_TITLE });
  await waitFor(() => expect(openPart()).toBe("yours"));
  await settled(page.harness);
  return page;
}

/** Every part that opens from here on, the present one first. */
function watchParts(): { readonly seen: string[]; readonly stop: () => void } {
  const seen: string[] = [openPart()];
  const observer = new MutationObserver(() => {
    if (seen.at(-1) !== openPart()) seen.push(openPart());
  });
  const switches = tab("Add a connector").parentElement;
  if (switches === null) throw new Error("The tabs have no list.");
  observer.observe(switches, { attributes: true, subtree: true });
  return { seen, stop: () => observer.disconnect() };
}

describe("a press in the list that stands over a trip", () => {
  it.each(["Connect octo-org", "Install on another account"])(
    "%s never leaves your connectors, and keeps the category",
    async (name) => {
      const page = await listOverTrip();
      page.harness.cloudResponses.set(
        `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
        () => {
          page.world.accounts = [CONNECTED];
          return json(200, githubConnectedResult(CONNECTED));
        },
      );
      const button = await screen.findByRole("button", { name });
      const parts = watchParts();

      await setupConnectorUser().click(button);
      await settled(page.harness);
      parts.stop();

      expect(parts.seen).toEqual(["yours"]);
      expect(category("Productivity").getAttribute("aria-pressed")).toBe(
        "true",
      );
    },
  );

  it("leaves GitHub to end as any trip does when ending it failed", async () => {
    const page = await listOverTrip();
    page.server.attempt = (_call, operation) =>
      operation === "cancel" ? wireJson(500, {}) : null;
    await setupConnectorUser().click(
      await screen.findByRole("button", { name: "Connect octo-org" }),
    );
    const again = await within(github()).findByRole("button", {
      name: "Cancel again",
    });
    page.server.attempt = () => null;

    await setupConnectorUser().click(again);

    await waitFor(() => expect(isTile(github())).toBe(true));
  });
});

describe("a window over the list in the phone's drawer", () => {
  afterEach(() => {
    setPhoneLayoutOnly(false);
    vi.restoreAllMocks();
  });

  it("never hands the focus back to an opener that is out of sight", async () => {
    setPhoneLayoutOnly(true);
    // jsdom focuses what is out of sight, which a browser does not.
    const focus: HTMLElement["focus"] = Reflect.get(
      HTMLElement.prototype,
      "focus",
    );
    const refused: HTMLElement[] = [];
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(
      function (this: HTMLElement, options) {
        if (this.closest("[hidden]") === null) focus.call(this, options);
        else refused.push(this);
      },
    );
    const page = await mount([CONNECTED], true);
    page.harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.loss}`, () =>
      json(200, {
        login: "octocat",
        accounts: ["octo-1"],
        partial: [],
        requests: [],
        recognition: false,
      }),
    );
    const menu = within(github()).getByRole("button", {
      name: "More for GitHub",
    });
    menu.focus();
    fireEvent.keyDown(menu, { key: "Enter" });
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Unlink my account" }),
    );
    await screen.findByRole("dialog", { name: "Unlink octocat?" });
    press("Add a connector");

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(tab("Add a connector")),
    );
    expect(refused).not.toContain(menu);
  });
});
