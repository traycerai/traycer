import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { isTile } from "./connector-list-test-support";
import {
  DISCONNECTED_ACCOUNT,
  GITHUB_ACCOUNT_PATHS,
  WAITING_ACCOUNT,
  WAITING_LINE,
  DENIED_LINE,
  EXPIRED_LINE,
  accountItem,
  githubItem,
  json,
  signedInAs,
} from "./environment-connectors-github-test-support";
import {
  GITHUB_AWAITING_RESULT,
  GITHUB_PATHS,
  chooseDisconnect,
  confirmDisconnect,
  githubConnectedResult,
} from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
} from "./connector-return-runtime-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  LIST_TITLE,
  CONNECTED,
  DECLINED,
  SWITCH,
  refused,
  mount,
  type Page,
  github,
  tab,
  openPart,
  partHolding,
  press,
  pressTile,
  leaveForGithub,
  answerClaim,
} from "./environment-connectors-github-parts-support";

describe("where GitHub is in the list's two parts", () => {
  it.each([
    { state: "no account", accounts: [], tile: true, part: "add" },
    {
      state: "a connected account",
      accounts: [CONNECTED],
      tile: false,
      part: "yours",
    },
    {
      state: "a request waiting for an owner",
      accounts: [WAITING_ACCOUNT],
      tile: false,
      part: "yours",
    },
    {
      state: "a declined request",
      accounts: [DECLINED],
      tile: false,
      part: "yours",
    },
    {
      state: "an account that is off",
      accounts: [DISCONNECTED_ACCOUNT],
      tile: false,
      part: "yours",
    },
  ])("has it under $part with $state", async ({ accounts, tile, part }) => {
    await mount(accounts, false);

    expect(isTile(github())).toBe(tile);
    expect(partHolding(github())).toBe(part);
  });

  it("is a row while it is being connected", async () => {
    const page = await mount([], false);

    await leaveForGithub(page);

    expect(isTile(github())).toBe(false);
    expect(partHolding(github())).toBe("yours");
  });

  it("is a row while its list of accounts is open", async () => {
    await mount([], true);

    await pressTile();
    await screen.findByRole("dialog", { name: LIST_TITLE });

    expect(isTile(github())).toBe(false);
    expect(partHolding(github())).toBe("yours");
  });

  it.each([
    { code: "connector_access_denied", line: DENIED_LINE },
    {
      code: "github_owner_required",
      line: /Only an owner can connect it/,
    },
  ])("is a row while $code stands", async ({ code, line }) => {
    const page = await mount([], false);
    await leaveForGithub(page);

    await answerClaim(page, refused(code));

    expect(await within(github()).findByText(line)).toBeTruthy();
    expect(isTile(github())).toBe(false);
    expect(partHolding(github())).toBe("yours");
  });
});

describe("coming back from GitHub", () => {
  it.each([
    {
      answer: "the list of accounts",
      result: { kind: "github-accounts" },
      accounts: [],
    },
    { answer: "the question about another user", result: SWITCH, accounts: [] },
    {
      answer: "cancelled on GitHub",
      result: refused("connector_access_denied"),
      accounts: [],
    },
    {
      answer: "a refusal",
      result: refused("github_owner_required"),
      accounts: [],
    },
    {
      answer: "a connection",
      result: githubConnectedResult(CONNECTED),
      accounts: [CONNECTED],
    },
    {
      answer: "a request sent to an owner",
      result: GITHUB_AWAITING_RESULT,
      accounts: [WAITING_ACCOUNT],
    },
  ])(
    "opens your connectors over Add a connector, with $answer",
    async ({ result, accounts }) => {
      const page = await mount([], false);
      await leaveForGithub(page);
      press("Add a connector");
      expect(openPart()).toBe("add");
      page.world.accounts = accounts;

      await answerClaim(page, result);

      await waitFor(() => expect(openPart()).toBe("yours"));
    },
  );

  it("opens them with the list that opens over a trip with no answer yet", async () => {
    const page = await mount([], true);
    await pressTile();
    await userEvent.click(
      await within(
        await screen.findByRole("dialog", { name: LIST_TITLE }),
      ).findByRole("button", { name: "Use another GitHub account" }),
    );
    await waitFor(() => expect(page.runtime.opened).toHaveLength(1));
    await settled(page.harness);
    press("Add a connector");
    expect(openPart()).toBe("add");

    fireEvent.focus(window);

    await screen.findByRole("dialog", { name: LIST_TITLE });
    await waitFor(() => expect(openPart()).toBe("yours"));
  });

  it("leaves what the person opened when the trip ran out", async () => {
    const page = await mount([], false);
    await leaveForGithub(page);
    press("Add a connector");

    await answerClaim(page, refused("connector_state_expired"));

    expect(await within(github()).findByText(EXPIRED_LINE)).toBeTruthy();
    expect(openPart()).toBe("add");
  });
});

/** Picks a category without GitHub, then finds GitHub's tile by searching. */
async function pressTileOutsideCategory(): Promise<void> {
  press("Add a connector");
  fireEvent.click(screen.getByRole("button", { name: "Productivity" }));
  const search = screen.getByRole("searchbox", { name: "Search connectors" });
  await userEvent.type(search, "github");
  await userEvent.click(within(github()).getByRole("button"));
}

async function expectBackOnTile(): Promise<void> {
  await waitFor(() => expect(isTile(github())).toBe(true));
  expect(openPart()).toBe("add");
  expect(github().closest("[hidden]")).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(within(github()).getByRole("button")),
  );
}

describe("a GitHub Connect that ends with nothing", () => {
  it("goes back to the tile when the list is closed", async () => {
    await mount([], true);
    await pressTileOutsideCategory();
    await screen.findByRole("dialog", { name: LIST_TITLE });

    await userEvent.keyboard("{Escape}");

    await expectBackOnTile();
  });

  it("goes back to the tile when the trip is cancelled", async () => {
    const page = await mount([], false);
    await pressTileOutsideCategory();
    await within(github()).findByText(WAITING_LINE);
    await settled(page.harness);

    await userEvent.click(
      within(github()).getByRole("button", { name: "Cancel" }),
    );

    await expectBackOnTile();
  });

  it("goes back to the tile when the line is dismissed", async () => {
    const page = await mount([], false);
    await pressTileOutsideCategory();
    await within(github()).findByText(WAITING_LINE);
    await settled(page.harness);
    await answerClaim(page, refused("connector_access_denied"));

    await userEvent.click(
      await within(github()).findByRole("button", { name: "Dismiss" }),
    );

    await expectBackOnTile();
  });

  it("stays where the person went while the cancel was on its way", async () => {
    const page = await mount([], false);
    await leaveForGithub(page);
    const held = Promise.withResolvers<void>();
    page.server.attempt = (call, operation) =>
      operation === "cancel"
        ? held.promise.then(() =>
            wireEnvelope(call, { kind: "cancelled" }, WIRE_PHASE_ID),
          )
        : null;
    await userEvent.click(
      within(github()).getByRole("button", { name: "Cancel" }),
    );
    press("Add a connector");
    press("Your connectors");

    held.resolve();
    await settled(page.harness);

    await waitFor(() => expect(isTile(github())).toBe(true));
    expect(openPart()).toBe("yours");
  });
});

/** The person presses the "⋯" or the button that leads to what ends it. */
function focusIn(scope: HTMLElement, name: string | RegExp): void {
  within(scope).getByRole("button", { name }).focus();
}

describe("what takes GitHub out of your connectors", () => {
  it.each([
    {
      action: "Disconnect",
      account: CONNECTED,
      run: async (page: Page) => {
        page.harness.cloudResponses.set(
          `POST ${GITHUB_PATHS.disconnect(CONNECTED.linkId)}`,
          () => {
            page.world.accounts = [];
            return json(200, { status: "disconnected" });
          },
        );
        const line = accountItem(await githubItem(), "octo-1");
        focusIn(line, /^More for /);
        chooseDisconnect(line);
        confirmDisconnect();
      },
    },
    {
      action: "Stop waiting",
      account: WAITING_ACCOUNT,
      run: async (page: Page) => {
        page.harness.cloudResponses.set(
          `POST ${GITHUB_PATHS.disconnect(WAITING_ACCOUNT.linkId)}`,
          () => {
            page.world.accounts = [];
            return json(200, { status: "disconnected" });
          },
        );
        const line = accountItem(await githubItem(), "octo-1");
        focusIn(line, "Stop waiting");
        fireEvent.click(
          within(line).getByRole("button", { name: "Stop waiting" }),
        );
      },
    },
    {
      action: "Unlink",
      account: CONNECTED,
      run: async (page: Page) => {
        page.harness.cloudResponses.set(
          `GET ${GITHUB_ACCOUNT_PATHS.loss}`,
          () =>
            json(200, {
              login: "octocat",
              accounts: ["octo-1"],
              partial: [],
              requests: [],
              recognition: false,
            }),
        );
        page.harness.cloudResponses.set(
          `POST ${GITHUB_ACCOUNT_PATHS.unlink}`,
          () => {
            page.world.accounts = [];
            page.world.signIn = signedInAs("none", null, false);
            return json(200, { status: "unlinked" });
          },
        );
        const menu = within(github()).getByRole("button", {
          name: "More for GitHub",
        });
        menu.focus();
        fireEvent.keyDown(menu, { key: "Enter" });
        fireEvent.click(
          screen.getByRole("menuitem", { name: "Unlink my account" }),
        );
        fireEvent.click(
          within(
            await screen.findByRole("dialog", { name: "Unlink octocat?" }),
          ).getByRole("button", { name: "Unlink" }),
        );
      },
    },
  ])(
    "keeps the person there after $action, with focus on its tab",
    async ({ account, run }) => {
      const page = await mount([account], true);

      await run(page);

      await waitFor(() => expect(isTile(github())).toBe(true));
      await settled(page.harness);
      expect(openPart()).toBe("yours");
      await waitFor(() =>
        expect(document.activeElement).toBe(tab("Your connectors")),
      );
    },
  );
});
