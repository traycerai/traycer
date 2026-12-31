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
import {
  GITHUB_ACCOUNT_PATHS,
  json,
} from "./environment-connectors-github-test-support";
import { githubConnectedResult } from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
} from "./connector-return-runtime-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  LIST_TITLE,
  CONNECTED,
  SWITCH,
  mount,
  type Page,
  github,
  tab,
  openPart,
  press,
  list,
  answerClaim,
  startTrip,
} from "./environment-connectors-github-parts-support";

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
  const page = await startTrip(accounts);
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
    await startTrip([]);
    await pressWithFocus("Your connectors");

    // A click that moves no focus, so the tab keeps it as the row goes.
    fireEvent.click(within(github()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(openPart()).toBe("add"));
    expect(document.activeElement).toBe(tab("Your connectors"));
    focusedAgain();

    expect(openPart()).toBe("add");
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
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
      options,
    ) {
      if (this.closest("[hidden]") === null) focus.call(this, options);
      else refused.push(this);
    });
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
