import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import {
  LIST_VERSION,
  MANAGE_URL,
  listAnswer,
  listed,
  mountList,
  openList,
  openLoaded,
  GITHUB_ACCOUNT_PATHS,
  githubItem,
  json,
  mountGithubReturns,
  newWorld,
  posts,
  renderPage,
  requestsTo,
  signedInAs,
} from "./environment-connectors-github-test-support";
import { choose } from "./connector-list-test-support";
import {
  githubAccount,
  GITHUB_SELECTION_VERSION,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import { openConnectorAuthorization } from "./environment-mcp-servers-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import { type TeamPageHarness } from "./team-configuration-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";

function listReads(harness: TeamPageHarness): number {
  return requestsTo(harness, "GET", GITHUB_ACCOUNT_PATHS.list).length;
}

function press(scope: HTMLElement, name: string): void {
  fireEvent.click(within(scope).getByRole("button", { name }));
}

describe("the GitHub account list", () => {
  it("opens without a browser, reads once, and again only on a return from a page opened from it", async () => {
    const { harness, wire } = await mountList({
      status: "known",
      list: () => listAnswer([listed("octo-org", {})]),
    });
    const list = await openLoaded(harness, "octo-org");
    expect(within(list).getByText("Signed in as octocat")).toBeTruthy();

    fireEvent.focus(window);
    await settled(harness);
    expect(listReads(harness)).toBe(1);

    press(list, "Check octo-org on GitHub");
    expect(openConnectorAuthorization).toHaveBeenCalledExactlyOnceWith(
      MANAGE_URL,
      "account",
      null,
    );
    fireEvent.focus(window);

    await waitFor(() => expect(listReads(harness)).toBe(2));
    expect(wire.prepares()).toEqual([]);
  });

  it("says each account's kind, state and other environments, and offers a message where only an owner can connect", async () => {
    const { harness } = await mountList({
      status: "known",
      list: () =>
        listAnswer([
          listed("octocat", {
            installationId: "1",
            accountType: "User",
            repositorySelection: "all",
            alsoIn: ["Staging"],
          }),
          listed("octo-done", { installationId: "2", state: "connected" }),
          listed("octo-asked", {
            installationId: null,
            state: "waiting",
            repositorySelection: null,
            repositoryCount: null,
            manageUrl: null,
          }),
          listed("octo-theirs", { installationId: "3", state: "owner_only" }),
        ]),
    });
    const list = await openLoaded(harness, "octo-done");
    const account = (login: string) =>
      within(list)
        .getAllByRole("listitem")
        .find((item) => item.textContent.includes(login)) ?? list;

    expect(account("Your account").textContent).toContain(
      "Your account · All repositories",
    );
    expect(account("Your account").textContent).toContain("Also in Staging");
    expect(account("octo-done").textContent).toContain("Connected");
    expect(account("octo-asked").textContent).toContain(
      "Waiting for a GitHub owner",
    );
    expect(account("octo-theirs").textContent).toContain(
      "Only an owner can connect it",
    );
    expect(
      within(list)
        .getAllByRole("button", { name: /^(Connect |Copy message)/u })
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        ),
    ).toEqual(["Connect octocat", "Copy message"]);
  });

  it("says it is loading, then that it couldn't load, and reads again from Try again", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const { harness } = await mountList({
      status: "known",
      list: () => listAnswer([listed("octo-org", {})]),
    });
    harness.cloudResponses.set(
      `GET ${GITHUB_ACCOUNT_PATHS.list}`,
      () => held.promise,
    );
    const list = await openList();
    expect(within(list).getByText("Loading accounts")).toBeTruthy();

    held.resolve(json(500, {}));
    await within(list).findByText("Couldn’t load GitHub accounts");
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
      listAnswer([listed("octo-org", {})]),
    );
    press(list, "Try again");

    expect(await screen.findByText("octo-org")).toBeTruthy();
    expect(listReads(harness)).toBe(2);
  });

  it("says the sign-in ended and signs in again in the browser", async () => {
    const { harness, wire } = await mountList({
      status: "known",
      list: () => json(409, { code: "github_sign_in_required" }),
    });
    const list = await openLoaded(harness, "Your GitHub sign-in ended");

    press(list, "Sign in");

    await waitFor(() => expect(wire.prepares()).toHaveLength(1));
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "connect",
    });
  });

  it.each([
    { connected: 0, line: null },
    { connected: 1, line: "octo-org stays connected." },
    { connected: 2, line: "Your connected accounts stay connected." },
  ])(
    "describes what stays connected when the list marks $connected as connected",
    async ({ connected, line }) => {
      const { harness } = await mountList({
        status: "known",
        list: () =>
          listAnswer([
            listed("octocat", {
              accountType: "User",
              state: connected === 2 ? "connected" : "available",
              alsoIn: ["Staging"],
            }),
            listed("octo-org", {
              installationId: "43",
              state: connected > 0 ? "connected" : "available",
            }),
          ]),
      });
      const list = await openLoaded(harness, "octo-org");
      const note = within(list).queryByText(/stays? connected\.$/u);
      expect(note?.textContent ?? null).toBe(line);
    },
  );

  it("offers the install trip separately from the switch user action", async () => {
    const { harness, wire } = await mountList({
      status: "known",
      list: () => listAnswer([listed("octo-org", {})]),
    });
    const list = await openLoaded(harness, "octo-org");
    expect(within(list).getByText("Signed in as octocat")).toBeTruthy();
    expect(
      within(list).getByRole("button", { name: "Switch user" }),
    ).toBeTruthy();

    press(list, "Install on another account");

    await waitFor(() => expect(wire.prepares()).toHaveLength(1));
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "install",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts the switch trip from Switch user beside the signed-in account", async () => {
    const { harness, wire } = await mountList({
      status: "known",
      list: () => listAnswer([]),
    });
    const list = await openLoaded(harness, "Signed in as octocat");
    expect(
      within(list).getByRole("button", { name: "Install on another account" }),
    ).toBeTruthy();
    press(list, "Switch user");

    await waitFor(() => expect(wire.prepares()).toHaveLength(1));
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "switch",
    });
  });

  it.each(["pending indefinitely", "generic error"] as const)(
    "keeps Switch user reachable and starts its trip while the account list is %s",
    async (state) => {
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const { harness, wire } = await mountList({
        status: "known",
        list: () => listAnswer([]),
      });
      harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
        state === "pending indefinitely"
          ? held.promise
          : json(500, { error: "The account list is unavailable." }),
      );
      const list =
        state === "pending indefinitely"
          ? await openList()
          : await openLoaded(harness, "Couldn’t load GitHub accounts");

      if (state === "pending indefinitely")
        await within(list).findByText("Loading accounts");
      else
        expect(
          within(list).getByRole("button", { name: "Try again" }),
        ).toBeTruthy();
      expect(
        within(list).getByRole("button", { name: "Switch user" }),
      ).toBeTruthy();

      press(list, "Switch user");

      await waitFor(() => expect(wire.prepares()).toHaveLength(1));
      expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
        trip: "switch",
      });
    },
  );

  it("keeps Switch user available after the GitHub sign-in ends", async () => {
    const world = newWorld([githubAccount(1, {})]);
    world.signIn = signedInAs("ended", "octocat", false);
    const { harness, wire } = await mountGithubReturns(world, "editor", {});
    renderPage(harness);
    choose(await githubItem(), "Use another account");
    const list = await screen.findByRole("dialog", {
      name: "Choose a GitHub account",
    });
    expect(listReads(harness)).toBe(0);

    expect(within(list).getByRole("button", { name: "Sign in" })).toBeTruthy();
    expect(
      within(list).getByRole("button", { name: "Switch user" }),
    ).toBeTruthy();
    press(list, "Switch user");

    await waitFor(() => expect(wire.prepares()).toHaveLength(1));
    expect(wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "switch",
    });
  });

  it("sends one Connect with the installation and the list's version, closes, and goes on though the page closes", async () => {
    const world = newWorld([]);
    world.signIn = signedInAs("known", "octocat", false);
    const { harness } = await mountGithubReturns(world, "editor", {});
    harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
      listAnswer([listed("octo-org", {})]),
    );
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    harness.cloudResponses.set(
      `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
      () => held.promise,
    );
    const page = render(createElement(EnvironmentMcpServersPage), {
      wrapper: harness.Wrapper,
    });
    await githubItem();
    await settled(harness);
    const list = await openLoaded(harness, "octo-org");
    const connect = within(list).getByRole("button", {
      name: "Connect octo-org",
    });

    await withHeldConnectorNotifications(async () => {
      await act(async () => {
        fireEvent.click(connect);
        fireEvent.click(connect);
        await Promise.resolve();
      });
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      posts(harness, GITHUB_ACCOUNT_PATHS.connect).map(({ body }) => body),
    ).toEqual([{ installationId: "42", version: LIST_VERSION }]);

    page.unmount();
    renderPage(harness);
    const github = await githubItem();
    expect(await within(github).findByText("Connecting")).toBeTruthy();

    held.resolve(json(409, { code: "github_removed" }));
    expect(await within(github).findByText("Removed on GitHub")).toBeTruthy();
  });

  it.each([
    {
      status: "known" as const,
      closes: [{ version: GITHUB_SELECTION_VERSION }],
    },
    { status: "linked" as const, closes: [] },
  ])(
    "on Cancel with a $status sign-in, tells the server only of one that isn't linked",
    async ({ status, closes }) => {
      const { harness } = await mountList({
        status,
        list: () => listAnswer([listed("octo-org", {})]),
      });
      harness.cloudResponses.set(`POST ${GITHUB_ACCOUNT_PATHS.close}`, () =>
        json(200, {}),
      );
      const list = await openLoaded(harness, "octo-org");
      const github = screen.getByText("GitHub", { exact: true }).closest("li");
      expect(github?.textContent).toContain("Choose an account");

      press(list, "Cancel");

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(
        posts(harness, GITHUB_ACCOUNT_PATHS.close).map(({ body }) => body),
      ).toEqual(closes);
      expect(screen.queryByText("Choose an account")).toBeNull();
    },
  );

  it("lets no second press of a double press on Cancel reach the row behind it", async () => {
    const { harness, wire } = await mountList({
      status: "linked",
      list: () => listAnswer([listed("octo-org", {})]),
    });
    const list = await openLoaded(harness, "octo-org");

    fireEvent.click(within(list).getByRole("button", { name: "Cancel" }), {
      detail: 1,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The tile that opened the list, which would open it again.
    fireEvent.click(
      within(await githubItem()).getByRole("button", {
        name: "Connect GitHub",
      }),
      { detail: 2 },
    );

    await settled(harness);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(listReads(harness)).toBe(1);
    expect(wire.prepares()).toEqual([]);
  });

  it("does nothing for a press that belongs to a sign-in that ended", async () => {
    const { harness, signIn } = await mountList({
      status: "known",
      list: () => listAnswer([listed("octo-org", {})]),
    });
    const list = await openLoaded(harness, "octo-org");
    const connect = within(list).getByRole("button", {
      name: "Connect octo-org",
    });
    await settled(harness);

    signIn.reenter();
    fireEvent.click(connect);

    await settled(harness);
    expect(posts(harness, GITHUB_ACCOUNT_PATHS.connect)).toEqual([]);
  });
});

describe("the repositories of a listed account", () => {
  const NAMES = Array.from({ length: 12 }, (_, index) => `repo-${index + 1}`);

  it("are read when asked for, the first ten named and the rest counted", async () => {
    const { harness } = await mountList({
      status: "known",
      list: () => listAnswer([listed("octo-org", {})]),
    });
    const path = GITHUB_ACCOUNT_PATHS.repositories("42");
    harness.cloudResponses.set(`GET ${path}`, () =>
      json(200, { names: NAMES, more: false, manageUrl: null, alsoIn: [] }),
    );
    const list = await openLoaded(harness, "octo-org");
    await settled(harness);
    expect(requestsTo(harness, "GET", path)).toEqual([]);

    press(list, "12 repositories");

    expect(
      await within(list).findByText(
        `${NAMES.slice(0, 10).join(", ")} and 2 more`,
      ),
    ).toBeTruthy();
    expect(requestsTo(harness, "GET", path)).toHaveLength(1);
  });
});
