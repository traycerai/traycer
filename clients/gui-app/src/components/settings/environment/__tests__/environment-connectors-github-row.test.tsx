import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import {
  choose,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  GITHUB_ACCOUNT_PATHS,
  accountItem,
  githubItem,
  json,
  mountGithub,
  mountGithubReturns,
  newWorld,
  posts,
  renderPage,
  signedInAs,
  type World,
} from "./environment-connectors-github-test-support";
import {
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubConnectedResult,
} from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";

const OFF = { status: "disconnected", statusReason: null } as const;
const ASKED = {
  status: "awaiting_approval",
  statusReason: "github_install_requested",
} as const;
const APPROVED = {
  status: "awaiting_approval",
  statusReason: "github_install_approved",
} as const;

/** An account in one state: what its line says, and what an editor can press. */
interface LineState {
  readonly account: Partial<GithubConnectorAccount>;
  readonly line: string;
  /** Its buttons, then what its "⋯" holds. */
  readonly offers: readonly string[];
}

const STATES: readonly LineState[] = [
  {
    account: {},
    line: "Connected · 3 repositories",
    offers: ["Change repositories", "Disconnect for Acme"],
  },
  {
    account: { reason: "new_permissions" },
    line: "Connected · New permissions to approve",
    offers: ["Review on GitHub", "Change repositories", "Disconnect for Acme"],
  },
  {
    account: { ...OFF, reason: "suspended" },
    line: "Suspended on GitHub",
    offers: ["Unsuspend on GitHub", "Disconnect for Acme"],
  },
  {
    account: { ...OFF, reason: "suspended_by_traycer" },
    line: "Suspended on GitHub",
    offers: ["Disconnect for Acme"],
  },
  {
    account: { ...OFF, reason: "removed" },
    line: "Removed on GitHub",
    offers: ["Reconnect", "Disconnect for Acme"],
  },
  {
    account: { ...OFF, reason: "sign_in_ended" },
    line: "Not connected · 3 repositories",
    offers: ["Reconnect", "Disconnect for Acme"],
  },
  {
    account: { ...OFF, reason: "person_left", personName: "Dana" },
    line: "Dana left Acme",
    offers: ["Reconnect", "Disconnect for Acme"],
  },
  {
    account: { ...OFF, reason: "declined" },
    line: "Not approved on GitHub",
    offers: ["Ask again", "Dismiss"],
  },
  {
    account: { ...OFF, reason: "installed_not_connected" },
    line: "Installed on GitHub, not connected",
    offers: ["Connect", "Dismiss"],
  },
  {
    account: { ...ASKED, reason: "owner_can_finish" },
    line: "An owner of octo-1 can finish connecting",
    offers: ["Copy message", "Stop waiting"],
  },
  {
    account: ASKED,
    line: "Waiting for a GitHub owner",
    offers: ["Copy message", "Stop waiting"],
  },
  {
    account: APPROVED,
    line: "Approved on GitHub",
    offers: ["Connect", "Stop waiting"],
  },
  {
    account: { ...APPROVED, reason: "sign_in_ended" },
    line: "Approved on GitHub",
    offers: ["Sign in", "Stop waiting"],
  },
];

/** Buttons that name the account read the same words beside every one. */
function plain(name: string, login: string): string {
  return name.replace(new RegExp(`(?: with)? ${login}$`, "u"), "");
}

/** One account per state, `octo-1` and on. Nine fit one page's identifiers. */
function accountsOf(states: readonly LineState[]): GithubConnectorAccount[] {
  return states.map((state, index) => githubAccount(index + 1, state.account));
}

async function row(
  world: World,
  role: "editor" | "viewer",
): Promise<HTMLElement> {
  const harness = mountGithub(world, role, [], []);
  renderPage(harness);
  const github = await githubItem();
  await settled(harness);
  return github;
}

describe("an account's line under GitHub's row", () => {
  it.each([
    { group: "connected or off", states: STATES.slice(0, 7) },
    { group: "given up or waiting", states: STATES.slice(7) },
  ])("says and offers what its state calls for: $group", async ({ states }) => {
    const github = await row(newWorld(accountsOf(states)), "editor");

    states.forEach((state, index) => {
      const login = `octo-${index + 1}`;
      const line = accountItem(github, login);
      expect(within(line).getByRole("status").textContent).toBe(
        state.line.replace("octo-1", login),
      );
      expect(
        offeredBy(line)
          .filter((name) => !/^\d+ repositor/u.test(name))
          .map((name) => plain(name, login)),
      ).toEqual(state.offers);
    });
  });

  it("gives a viewer nothing to press on any line", async () => {
    const github = await row(
      newWorld(accountsOf(STATES.slice(0, 9))),
      "viewer",
    );

    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9])
      expect(offeredBy(accountItem(github, `octo-${n}`))).toEqual([]);
  });
});

describe("an account's repository count", () => {
  const account = githubAccount(1, { installationId: "42" });

  it.each(["none", "ended"] as const)(
    "is only words for an editor whose sign-in is %s",
    async (status) => {
      const world = newWorld([account]);
      world.signIn = signedInAs(status, "octocat", false);

      const github = await row(world, "editor");

      expect(github.textContent).toContain("3 repositories");
      expect(
        within(github).queryByRole("button", { name: "3 repositories" }),
      ).toBeNull();
      expect(github.querySelector('[data-connector^="github/"]')).toBeNull();
    },
  );

  it("folds one healthy account into GitHub's header and keeps its actions in More", async () => {
    const world = newWorld([account]);
    world.signIn = signedInAs("linked", "octocat", false);
    const github = await row(world, "editor");

    expect(
      github.querySelector('[data-connector-status="GitHub"]')?.textContent,
    ).toBe("Connected");
    expect(github.textContent).toContain("octo-1 · 3 repositories");
    expect(
      within(github).getByRole("button", { name: "3 repositories" }),
    ).toBeTruthy();
    expect(github.querySelector('[data-connector^="github/"]')).toBeNull();
    expect(menuOf(github)).toEqual(
      expect.arrayContaining(["Change repositories", "Disconnect for Acme"]),
    );
  });

  it("keeps one unhealthy account on its own line", async () => {
    const world = newWorld([githubAccount(1, { ...OFF, reason: "suspended" })]);

    const github = await row(world, "editor");
    const line = accountItem(github, "octo-1");

    expect(line).not.toBe(github);
    expect(within(line).getByRole("status").textContent).toBe(
      "Suspended on GitHub",
    );
  });
});

describe("GitHub's own row", () => {
  const lost = githubAccount(1, { ...OFF, reason: "sign_in_ended" });
  const unlinked = githubAccount(1, { ...OFF, reason: "unlinked" });

  it.each([
    {
      state: "a sign-in of the viewer's that ended",
      account: lost,
      signIn: signedInAs("ended", "octocat", false),
      standing: "Your GitHub sign-in ended",
      button: "Sign in",
    },
    {
      state: "a user the viewer unlinked",
      account: unlinked,
      signIn: signedInAs("none", null, false),
      standing: "Not connected",
      button: "Sign in",
    },
  ])(
    "has the one Sign in, and the line none, after $state",
    async ({ account, signIn, standing, button }) => {
      const world = newWorld([account]);
      world.signIn = signIn;

      const github = await row(world, "editor");

      expect(standingOf(github)).toBe(standing);
      expect(within(github).getByRole("button", { name: button })).toBeTruthy();
      expect(
        within(github).queryByRole("button", { name: "Add account" }),
      ).toBeNull();
      expect(offeredBy(accountItem(github, "octo-1"))).toEqual([
        "Disconnect for Acme",
      ]);
    },
  );

  it("keeps Switch user available after unlink while preserving the direct Sign in button", async () => {
    const world = newWorld([unlinked]);
    world.signIn = signedInAs("none", null, false);
    const { harness, wire } = await mountGithubReturns(world, "editor", {});
    renderPage(harness);
    const github = await githubItem();
    await settled(harness);

    expect(
      within(github).getByRole("button", { name: "Sign in" }),
    ).toBeTruthy();
    choose(github, "Use another account");
    const chooser = await screen.findByRole("dialog", {
      name: "Choose a GitHub account",
    });
    expect(
      within(chooser).getByRole("button", { name: "Sign in" }),
    ).toBeTruthy();
    expect(
      within(chooser).getByRole("button", { name: "Switch user" }),
    ).toBeTruthy();

    fireEvent.click(
      within(chooser).getByRole("button", { name: "Switch user" }),
    );

    await waitFor(() => expect(wire.prepares()).toHaveLength(1));
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "switch",
    });
  });
});

describe("an account connected without a browser", () => {
  const account = githubAccount(1, {
    ...OFF,
    reason: "installed_not_connected",
    installationId: "42",
  });

  /** The row over `account`, with Connect answered by `answer`. */
  async function pressConnectOnLine(
    answer: (world: World) => Promise<EnvironmentTransportAnswer>,
  ) {
    const world = newWorld([account]);
    world.signIn = signedInAs("linked", "octocat", false);
    const harness = mountGithub(world, "editor", [], []);
    harness.cloudResponses.set(`POST ${GITHUB_ACCOUNT_PATHS.connect}`, () =>
      answer(world),
    );
    renderPage(harness);
    const github = await githubItem();
    await settled(harness);
    choose(accountItem(github, "octo-1"), "Connect octo-1");
    return { harness, github, world };
  }

  it("says Connecting with nothing to press on it or on GitHub's row, sends the installation and version, and ends connected", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const { harness, github, world } = await pressConnectOnLine(
      () => held.promise,
    );

    await waitFor(() =>
      expect(accountItem(github, "octo-1").textContent).toContain("Connecting"),
    );
    expect(within(github).queryAllByRole("button")).toEqual([]);
    expect(posts(harness, GITHUB_ACCOUNT_PATHS.connect)[0].body).toEqual({
      installationId: "42",
      version: GITHUB_SELECTION_VERSION,
    });

    const connected = githubAccount(1, {});
    world.accounts = [connected];
    held.resolve(json(200, githubConnectedResult(connected)));

    await waitForOffer(() => expect(standingOf(github)).toBe("Connected"));
    expect(accountItem(github, "octo-1").textContent).not.toContain(
      "Connecting",
    );
  });

  it.each([
    {
      code: "github_removed",
      line: "Removed on GitHub",
      offers: ["Reconnect", "Dismiss"],
    },
    {
      code: "github_suspended",
      line: "Suspended on GitHub",
      offers: ["Dismiss"],
    },
    {
      code: "github_owner_required",
      line: "Only an owner can connect it",
      offers: ["Copy message", "Dismiss"],
    },
    {
      code: "github_sign_in_required",
      line: "Your GitHub sign-in ended",
      offers: ["Sign in", "Dismiss"],
    },
    {
      code: "broker_unavailable",
      line: "GitHub didn’t answer",
      offers: ["Try again", "Dismiss"],
    },
    {
      code: "revision_conflict",
      line: "Couldn't connect GitHub.",
      offers: ["Try again", "Dismiss"],
    },
  ])(
    "says $code on the account's line, whose ✕ takes it back",
    async ({ code, line, offers }) => {
      const { harness, github } = await pressConnectOnLine(() =>
        Promise.resolve(json(409, { code })),
      );

      const refused = () => accountItem(github, "octo-1");
      await waitFor(() =>
        expect(within(refused()).getByRole("status").textContent).toBe(line),
      );
      expect(offeredBy(refused()).map((name) => plain(name, "octo-1"))).toEqual(
        offers,
      );
      await settled(harness);

      fireEvent.click(
        within(refused()).getByRole("button", { name: "Dismiss" }),
      );

      expect(within(refused()).getByRole("status").textContent).toBe(
        "Installed on GitHub, not connected",
      );
      expect(screen.queryByText(line)).toBeNull();
    },
  );
});
