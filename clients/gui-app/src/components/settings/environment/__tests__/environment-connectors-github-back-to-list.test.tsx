import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import type { GithubListedAccount } from "@traycer/protocol/environment/github-accounts";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  GITHUB_ACCOUNT_PATHS,
  LIST_VERSION,
  WAITING_LINE,
  accountItem,
  comeBack,
  githubItem,
  json,
  listAnswer,
  listed,
  mountGithubReturns,
  mountListOver,
  newWorld,
  openLoaded,
  posts,
  renderPage,
  requestsTo,
  signedInAs,
  type World,
} from "./environment-connectors-github-test-support";
import {
  githubAccount,
  githubConnectedResult,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireJson,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import { choose } from "./connector-list-test-support";
import { settled } from "./environment-connectors-plain-row-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const LIST_TITLE = "Choose a GitHub account";
/** The account GitHub connects on the trip. */
const TRIP_ACCOUNT = githubAccount(1, {});
const OTHER_ACCOUNT = githubAccount(2, {
  accountLogin: "octo-other",
  installationId: "43",
});

type Attempt = NonNullable<ConnectorReturnWireOptions["attempt"]>;

function answerStatus(result: unknown): Attempt {
  return (call, operation) =>
    operation === "status" ? wireEnvelope(call, result, WIRE_PHASE_ID) : null;
}

interface ListMount {
  readonly harness: TeamPageHarness;
  readonly wire: ConnectorReturnWire;
  readonly runtime: ConnectorRuntimeFixture;
}

interface ListServer {
  accounts: GithubListedAccount[];
  attempt: Attempt;
}

afterEach(() => {
  setPhoneLayoutOnly(false);
});

/** The page with its list open, over an attempt wire a test may change. */
async function mountOpenList(): Promise<Page> {
  const server: ListServer = {
    accounts: [listed("octo-org", {})],
    attempt: () => null,
  };
  const mounted = await mountListOver(
    { status: "known", list: () => listAnswer(server.accounts) },
    { attempt: (call, operation) => server.attempt(call, operation) },
  );
  await openLoaded(mounted.harness, "octo-org");
  return { ...mounted, server };
}

interface Page extends ListMount {
  readonly world: World;
  readonly server: ListServer;
}

function press(scope: HTMLElement, name: string): void {
  fireEvent.click(within(scope).getByRole("button", { name }));
}

async function leave(page: Page): Promise<void> {
  const trips = page.runtime.opened.length + 1;
  press(
    screen.getByRole("dialog", { name: LIST_TITLE }),
    "Install on another account",
  );
  await waitFor(() => expect(page.runtime.opened).toHaveLength(trips));
  await settled(page.harness);
}

async function awayFromList(): Promise<Page> {
  const page = await mountOpenList();
  await leave(page);
  expect(queryList()).toBeNull();
  return page;
}

/** The person comes back to the app, and what that reads has answered. */
async function returnToApp(page: ListMount): Promise<void> {
  fireEvent.focus(window);
  await settled(page.harness);
}

async function backInList(): Promise<Page> {
  const page = await awayFromList();
  await returnToApp(page);
  expect(screen.getByRole("dialog", { name: LIST_TITLE })).toBeTruthy();
  return page;
}

function queryList(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: LIST_TITLE, hidden: true });
}

function listReads(page: ListMount): number {
  return requestsTo(page.harness, "GET", GITHUB_ACCOUNT_PATHS.list).length;
}

function calls(page: Page, operation: string): number {
  return page.wire.attemptCalls().filter((call) => call.operation === operation)
    .length;
}

function connects(page: Page): unknown[] {
  return posts(page.harness, GITHUB_ACCOUNT_PATHS.connect).map(
    ({ body }) => body,
  );
}

/** The row lists `account`, whichever element draws it by then. */
async function expectConnected(account: GithubConnectorAccount) {
  await waitFor(async () =>
    accountItem(await githubItem(), account.accountLogin ?? ""),
  );
}

function connectInList(login: string): HTMLElement {
  return within(screen.getByRole("dialog", { name: LIST_TITLE })).getByRole(
    "button",
    { name: `Connect ${login}` },
  );
}

describe("coming back from the account list's Install on another account", () => {
  it("opens the list again, read afresh, over the trip that goes on", async () => {
    const page = await awayFromList();
    const reads = listReads(page);
    page.server.accounts = [
      listed("octo-org", {}),
      listed("octo-new", { installationId: "44" }),
    ];

    await returnToApp(page);

    const list = screen.getByRole("dialog", { name: LIST_TITLE });
    expect(await within(list).findByText("octo-new")).toBeTruthy();
    expect(listReads(page)).toBeGreaterThan(reads);
    expect(calls(page, "cancel")).toBe(0);
  });

  it("waits for the status read before it opens the list", async () => {
    const page = await awayFromList();
    const held = Promise.withResolvers<void>();
    page.server.attempt = (call, operation) =>
      operation === "status"
        ? held.promise.then(() =>
            wireEnvelope(call, { kind: "waiting" }, WIRE_PHASE_ID),
          )
        : null;
    const statusReads = calls(page, "status");

    fireEvent.focus(window);
    await waitFor(() =>
      expect(calls(page, "status")).toBeGreaterThan(statusReads),
    );

    expect(queryList()).toBeNull();
    held.resolve();
    expect(
      await screen.findByRole("dialog", { name: LIST_TITLE }),
    ).toBeTruthy();
  });

  it("never opens the list when the status read finds the account connected", async () => {
    const page = await awayFromList();
    const reads = listReads(page);
    page.world.accounts = [TRIP_ACCOUNT];
    page.server.attempt = answerStatus(githubConnectedResult(TRIP_ACCOUNT));

    await returnToApp(page);

    await expectConnected(TRIP_ACCOUNT);
    expect(queryList()).toBeNull();
    expect(listReads(page)).toBe(reads);
  });

  it("asks about another GitHub user instead of opening the list", async () => {
    const page = await awayFromList();
    page.server.attempt = answerStatus({
      kind: "github-switch",
      from: "octocat",
      to: "hubot",
      loss: { accounts: [], partial: [], requests: [], recognition: false },
    });

    await returnToApp(page);

    expect(
      await screen.findByRole("dialog", {
        name: "Switch GitHub user to hubot?",
      }),
    ).toBeTruthy();
    expect(queryList()).toBeNull();
  });

  it("leaves a closed list closed, and the trip waiting with its sign-in", async () => {
    const page = await backInList();

    press(screen.getByRole("dialog", { name: LIST_TITLE }), "Cancel");
    await waitFor(() => expect(queryList()).toBeNull());
    await returnToApp(page);

    expect(queryList()).toBeNull();
    expect(calls(page, "cancel")).toBe(0);
    expect(posts(page.harness, GITHUB_ACCOUNT_PATHS.close)).toEqual([]);
    const github = await githubItem();
    expect(within(github).getByText(WAITING_LINE)).toBeTruthy();
    expect(within(github).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("opens nothing after a trip that Switch user began from the account chooser", async () => {
    const world = newWorld([TRIP_ACCOUNT]);
    world.signIn = signedInAs("linked", "octocat", false);
    const page = await mountGithubReturns(world, "editor", {});
    renderPage(page.harness);
    const github = await githubItem();
    await settled(page.harness);

    page.harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
      listAnswer([]),
    );
    choose(github, "Use another account");
    fireEvent.click(await screen.findByRole("button", { name: "Switch user" }));
    await waitFor(() => expect(page.runtime.opened).toHaveLength(1));
    expect(page.wire.prepares()[0].body.selection).toHaveProperty("github", {
      trip: "switch",
    });
    const reads = listReads(page);

    await returnToApp(page);

    expect(queryList()).toBeNull();
    expect(listReads(page)).toBe(reads);
  });

  it.each([
    {
      what: "another dialog is open",
      open: () =>
        render(
          <Dialog open>
            <DialogContent aria-describedby={undefined}>
              <DialogTitle>Another window</DialogTitle>
            </DialogContent>
          </Dialog>,
        ),
    },
    {
      what: "the phone's navigation drawer is open",
      open: () =>
        render(
          <div role="dialog" data-overlay-surface="open">
            Navigation
          </div>,
        ),
    },
    {
      what: "a focused field has text",
      open: () => {
        const view = render(<input aria-label="Draft" defaultValue="half" />);
        view.getByRole("textbox").focus();
        return view;
      },
    },
    {
      what: "an empty field of a form is focused",
      open: () => {
        const view = render(
          <form>
            <input aria-label="Draft" />
          </form>,
        );
        view.getByRole("textbox").focus();
        return view;
      },
    },
  ])("opens nothing while $what, nor on the next return", async ({ open }) => {
    const page = await awayFromList();
    const blocker = open();

    await returnToApp(page);
    expect(queryList()).toBeNull();
    act(() => blocker.unmount());
    await returnToApp(page);

    expect(queryList()).toBeNull();
  });

  it("opens the list over a window that the view was opened from", async () => {
    // Mounted before the page, so it lies under it.
    render(
      <Dialog open modal={false}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>The window underneath</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    await backInList();
  });

  it("opens the list over the window it is in when the sign-in is renewed meanwhile", async () => {
    const page = await awayFromList();
    // The view moves into a window, as Settings and a bot's window hold it.
    cleanup();
    const { Wrapper } = page.harness;
    render(
      <Wrapper>
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Settings</DialogTitle>
            <EnvironmentMcpServersPage />
          </DialogContent>
        </Dialog>
      </Wrapper>,
    );
    await githubItem();
    await settled(page.harness);
    const held = Promise.withResolvers<void>();
    page.server.attempt = (call, operation) =>
      operation === "status"
        ? held.promise.then(() =>
            wireEnvelope(call, { kind: "waiting" }, WIRE_PHASE_ID),
          )
        : null;
    const statusReads = calls(page, "status");
    fireEvent.focus(window);
    await waitFor(() =>
      expect(calls(page, "status")).toBeGreaterThan(statusReads),
    );

    await page.runtime.refreshSession();
    held.resolve();
    await settled(page.harness);

    expect(
      await screen.findByRole("dialog", { name: LIST_TITLE }),
    ).toBeTruthy();
  });

  it("opens nothing after GitHub's answer came back, also when its claim was lost", async () => {
    const page = await awayFromList();
    page.server.attempt = (_call, operation) =>
      operation === "redeem" ? wireJson(500, {}) : null;

    comeBack(page.wire.prepares()[0].attemptId);
    await returnToApp(page);
    await returnToApp(page);

    expect(calls(page, "redeem")).toBe(1);
    expect(queryList()).toBeNull();
  });

  it("closes the list when GitHub's answer arrives, with one connection", async () => {
    const page = await backInList();
    page.world.accounts = [TRIP_ACCOUNT];
    page.server.attempt = (call, operation) =>
      operation === "redeem"
        ? wireEnvelope(call, githubConnectedResult(TRIP_ACCOUNT), WIRE_PHASE_ID)
        : null;

    comeBack(page.wire.prepares()[0].attemptId);

    await waitFor(() => expect(queryList()).toBeNull());
    await expectConnected(TRIP_ACCOUNT);
    await settled(page.harness);
    expect(calls(page, "redeem")).toBe(1);
    expect(calls(page, "cancel")).toBe(0);
    expect(page.wire.prepares()).toHaveLength(1);
    expect(connects(page)).toEqual([]);
  });

  it("ends the trip once and connects the chosen account, pressed twice", async () => {
    const page = await awayFromList();
    page.server.accounts = [
      listed("octo-org", {}),
      listed("octo-other", { installationId: "43" }),
    ];
    await returnToApp(page);
    await screen.findByText("octo-other");
    const cancelsAtConnect: number[] = [];
    page.harness.cloudResponses.set(
      `POST ${GITHUB_ACCOUNT_PATHS.connect}`,
      () => {
        cancelsAtConnect.push(calls(page, "cancel"));
        page.world.accounts = [OTHER_ACCOUNT];
        return json(200, githubConnectedResult(OTHER_ACCOUNT));
      },
    );
    const connect = connectInList("octo-other");

    await withHeldConnectorNotifications(async () => {
      await act(async () => {
        fireEvent.click(connect);
        fireEvent.click(connect);
        await Promise.resolve();
      });
    });

    await expectConnected(OTHER_ACCOUNT);
    await settled(page.harness);
    expect(queryList()).toBeNull();
    expect(connects(page)).toEqual([
      { installationId: "43", version: LIST_VERSION },
    ]);
    expect(cancelsAtConnect).toEqual([1]);
    expect(calls(page, "cancel")).toBe(1);
  });

  it("connects nothing else when GitHub had connected the trip's account", async () => {
    const page = await backInList();
    page.world.accounts = [TRIP_ACCOUNT];
    page.server.attempt = (call, operation) =>
      operation === "cancel"
        ? wireEnvelope(call, githubConnectedResult(TRIP_ACCOUNT), WIRE_PHASE_ID)
        : null;

    fireEvent.click(connectInList("octo-org"));

    await expectConnected(TRIP_ACCOUNT);
    await settled(page.harness);
    expect(calls(page, "cancel")).toBe(1);
    expect(connects(page)).toEqual([]);
  });

  it("connects nothing when the trip can't be cancelled, and offers Cancel again", async () => {
    const page = await backInList();
    page.server.attempt = (_call, operation) =>
      operation === "cancel" ? wireJson(500, {}) : null;

    fireEvent.click(connectInList("octo-org"));

    const github = await githubItem();
    expect(
      await within(github).findByRole("button", { name: "Cancel again" }),
    ).toBeTruthy();
    await settled(page.harness);
    expect(connects(page)).toEqual([]);
  });

  it("connects the chosen account without waiting for what is read once the trip is over", async () => {
    const page = await backInList();
    const services = [...page.harness.cloudResponses.keys()].find((path) =>
      path.endsWith("/connector-services"),
    );
    const answer = page.harness.cloudResponses.get(services ?? "");
    if (services === undefined || answer === undefined)
      throw new Error("no services read");
    const reads = () =>
      requestsTo(page.harness, "GET", services.slice("GET ".length)).length;
    const before = reads();
    const held = Promise.withResolvers<void>();
    page.harness.cloudResponses.set(services, async (request) => {
      await held.promise;
      return answer(request);
    });

    fireEvent.click(connectInList("octo-org"));

    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await waitFor(() => expect(connects(page)).toHaveLength(1));
    held.resolve();
    await settled(page.harness);
    expect(connects(page)).toHaveLength(1);
  });

  it("starts a new trip from Install on another account, which opens the list again", async () => {
    const page = await backInList();

    await leave(page);

    expect(calls(page, "cancel")).toBe(1);
    expect(page.wire.prepares()).toHaveLength(2);
    expect(queryList()).toBeNull();
    await returnToApp(page);
    expect(screen.getByRole("dialog", { name: LIST_TITLE })).toBeTruthy();
  });

  it("reads the open list again on a later return", async () => {
    const page = await backInList();
    const reads = listReads(page);

    await returnToApp(page);

    expect(listReads(page)).toBe(reads + 1);
  });

  it("opens the list again as a sheet on a phone", async () => {
    setPhoneLayoutOnly(true);

    await backInList();

    expect(
      screen
        .getByRole("dialog", { name: LIST_TITLE })
        .hasAttribute("data-mobile-shell-touch-scope"),
    ).toBe(true);
  });
});
