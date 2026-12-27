import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect } from "vitest";
import type { GithubConnectorAccount } from "@traycer/protocol/environment/connector-installs";
import { connectedToolsService } from "./environment-connectors-plain-row-fixtures";
import {
  GITHUB_ACCOUNT_PATHS,
  WAITING_LINE,
  comeBack,
  githubItem,
  json,
  listAnswer,
  listed,
  mountGithubReturns,
  newWorld,
  renderPage,
  rowOf,
  signedInAs,
  type World,
} from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  SELECTED_TOOLS_SERVER_ID,
  githubAccount,
} from "./environment-connectors-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
  type ConnectorRuntimeFixture,
} from "./connector-return-runtime-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { settled } from "./environment-connectors-plain-row-support";

export const LIST_TITLE = "Choose a GitHub account";
export const CONNECTED = githubAccount(1, {});
export const OTHER = githubAccount(2, {
  accountLogin: "octo-other",
  installationId: "43",
});
export const DECLINED = githubAccount(1, {
  status: "awaiting_approval",
  reason: "declined",
});
export const SWITCH = {
  kind: "github-switch",
  from: "octocat",
  to: "hubot",
  loss: { accounts: [], partial: [], requests: [], recognition: false },
};
export const refused = (code: string) => ({
  kind: "refused",
  code,
  reason: null,
});

export type Attempt = NonNullable<ConnectorReturnWireOptions["attempt"]>;

export interface Server {
  attempt: Attempt;
}

/**
 * The page over `accounts`, with another connector connected so that the list
 * has both its parts.
 */
export async function mount(
  accounts: GithubConnectorAccount[],
  knownUser: boolean,
): Promise<Page> {
  const world = newWorld(accounts);
  if (knownUser) world.signIn = signedInAs("linked", "octocat", false);
  const server: Server = { attempt: () => null };
  const { harness, wire, runtime } = await mountGithubReturns(world, "editor", {
    attempt: (call, operation) => server.attempt(call, operation),
  });
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
    json(200, {
      connectors: [
        rowOf(world),
        connectedToolsService("linear", SELECTED_TOOLS_SERVER_ID),
      ],
    }),
  );
  harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
    listAnswer([
      listed("octo-org", {}),
      listed("octo-other", { installationId: "43" }),
    ]),
  );
  harness.queryClient.setQueryDefaults(["environment", "connector-services"], {
    retryDelay: 0,
  });
  renderPage(harness);
  await githubItem();
  await settled(harness);
  return { harness, wire, runtime, world, server };
}

export interface Page {
  readonly harness: TeamPageHarness;
  readonly wire: ConnectorReturnWire;
  readonly runtime: ConnectorRuntimeFixture;
  readonly world: World;
  readonly server: Server;
}

/** GitHub's row or tile, without opening the part it is in. */
export function github(): HTMLElement {
  const item = document.querySelector<HTMLElement>(
    'li[data-connector="github"]',
  );
  if (item === null) throw new Error("GitHub is not listed.");
  return item;
}

export function tab(name: "Your connectors" | "Add a connector"): HTMLElement {
  return screen.getByRole("tab", {
    name: new RegExp(`^${name}`),
    hidden: true,
  });
}

export function openPart(): "yours" | "add" {
  const yours = tab("Your connectors").getAttribute("aria-selected");
  const add = tab("Add a connector").getAttribute("aria-selected");
  if (yours === add) throw new Error("Neither part, or both, are open.");
  return yours === "true" ? "yours" : "add";
}

export function partHolding(item: HTMLElement): "yours" | "add" {
  return item.closest("[role=tabpanel]")?.id.endsWith("-yours") === true
    ? "yours"
    : "add";
}

export function press(name: "Your connectors" | "Add a connector"): void {
  fireEvent.mouseDown(tab(name));
}

export function list(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: LIST_TITLE });
}

/** Presses GitHub's tile, from the part that holds it. */
export async function pressTile(): Promise<void> {
  if (openPart() !== "add") press("Add a connector");
  await userEvent.click(within(github()).getByRole("button"));
}

/** A trip to GitHub, begun from the tile, up to the row that waits. */
export async function leaveForGithub(page: Page): Promise<void> {
  await pressTile();
  await within(github()).findByText(WAITING_LINE);
  await waitFor(() => expect(page.runtime.opened).toHaveLength(1));
  await settled(page.harness);
}

/** The browser comes back and GitHub's claim is answered with `result`. */
export async function answerClaim(page: Page, result: unknown): Promise<void> {
  page.server.attempt = (call, operation) =>
    operation === "redeem" ? wireEnvelope(call, result, WIRE_PHASE_ID) : null;
  comeBack(page.wire.prepares()[0].attemptId);
  await settled(page.harness);
}

export async function openAccountList(): Promise<HTMLElement> {
  await userEvent.click(
    within(github()).getByRole("button", { name: "More for GitHub" }),
  );
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Use another account" }),
  );
  return screen.findByRole("dialog", { name: LIST_TITLE });
}

export const LIT = "connector-row-connected";

/** A trip begun from the row of a connected GitHub. */
export async function leaveFromRow(): Promise<Page> {
  const page = await mount([CONNECTED], false);
  await userEvent.click(
    within(github()).getByRole("button", { name: "More for GitHub" }),
  );
  await userEvent.click(
    screen.getByRole("menuitem", { name: "Use another account" }),
  );
  await within(github()).findByText(WAITING_LINE);
  await waitFor(() => expect(page.runtime.opened).toHaveLength(1));
  await settled(page.harness);
  return page;
}

export async function expectNoTripLeft(page: Page): Promise<void> {
  await waitFor(() =>
    expect(within(github()).queryByText(WAITING_LINE)).toBeNull(),
  );
  await settled(page.harness);
}
