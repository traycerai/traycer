import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  APPROVED_ACCOUNT,
  GITHUB_ACCOUNT_PATHS,
  WAITING_ACCOUNT,
  WAITING_LINE,
  answerSeat,
  environmentARead,
  json,
  listAnswer,
  listed,
  mountGithubBoundary,
  newWorld,
  renderGithubWindow,
  rereadList,
  servicesReads,
  signedInAs,
  type World,
} from "./environment-connectors-github-test-support";
import {
  CONNECTOR_SERVICES_PATH,
  githubAccount,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  connectorReturnSteps,
  mountConnectorReturns,
} from "./connector-return-runtime-test-support";
import { holdNext, settled } from "./environment-connectors-plain-row-support";
import {
  teamEnvironmentList,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const LIST = "Choose a GitHub account";

/** env-a over `world` and the real return runtime, the seat read as `seat`. */
async function mount(world: World, seat: "editor" | "viewer" | "fails") {
  const harness = mountGithubBoundary(world, () =>
    teamEnvironmentList("editor"),
  );
  answerSeat(harness, seat);
  harness.cloudResponses.set(`GET ${GITHUB_ACCOUNT_PATHS.list}`, () =>
    listAnswer([listed("octo-org", {})]),
  );
  const { runtime } = await mountConnectorReturns(harness, {});
  return { harness, runtime };
}

function knownUser(): World {
  const world = newWorld([]);
  world.signIn = signedInAs("known", "octocat", false);
  return world;
}

function posted(harness: TeamPageHarness) {
  return harness.cloudRequests.filter(({ method }) => method === "POST");
}

/** The window's own Connect, once it can be pressed. */
async function connectButton(): Promise<HTMLElement> {
  const button = await screen.findByRole("button", { name: "Connect" });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
}

function invalidateServices(harness: TeamPageHarness): Promise<void> {
  return harness.queryClient.invalidateQueries({
    queryKey: ["environment", "connector-services"],
  });
}

/** A good reread, held until the row has gone so that it is drawn anew. */
async function rereadServices(harness: TeamPageHarness): Promise<void> {
  const reread = holdNext(harness, `GET ${CONNECTOR_SERVICES_PATH}`);
  act(() => {
    void invalidateServices(harness);
  });
  await reread.asked();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull(),
  );
  await act(async () => {
    reread.release(null);
    await Promise.resolve();
  });
}

/** Fails every services read until the returned function answers them again. */
function failServices(harness: TeamPageHarness): () => void {
  const services = `GET ${CONNECTOR_SERVICES_PATH}`;
  const good = harness.cloudResponses.get(services);
  if (good === undefined) throw new Error("The services have no answer.");
  harness.cloudResponses.set(services, () => json(500, {}));
  return () => harness.cloudResponses.set(services, good);
}

/** Refresh, once the read has failed: it tries once more, a second later. */
async function refreshAfterFailure(
  harness: TeamPageHarness,
): Promise<HTMLElement> {
  await waitFor(
    () => expect(environmentARead(harness).state.status).toBe("error"),
    { timeout: 4_000 },
  );
  return screen.getByRole("button", { name: "Refresh" });
}

function expectFocused(element: HTMLElement): Promise<void> {
  return waitFor(() => expect(document.activeElement).toBe(element));
}

/** A good reread of the services, then a failed one and its Refresh. */
async function rereadThenFailAndRetry(harness: TeamPageHarness): Promise<void> {
  await connectButton();
  await rereadServices(harness);
  await connectButton();
  const recover = failServices(harness);
  await act(() => invalidateServices(harness));
  const refresh = await refreshAfterFailure(harness);
  recover();
  await userEvent.click(refresh);
  await connectButton();
  await settled(harness);
}

describe("GitHub's Connect window starting by itself", () => {
  it("opens GitHub's page once, and after a Cancel only from Connect", async () => {
    const { harness, runtime } = await mount(newWorld([]), "editor");
    const { onReturn } = renderGithubWindow(harness);
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    await screen.findByText(WAITING_LINE);
    const reads = servicesReads(harness);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // Cancel rereads the services, which draws the row and its Connect anew.
    await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(reads));
    await settled(harness);
    await expectFocused(await connectButton());

    const back = screen.getByRole("button", { name: "Back" });
    act(() => back.focus());
    await rereadServices(harness);
    await connectButton();
    expect(document.activeElement).toBe(back);

    await rereadThenFailAndRetry(harness);
    expect(runtime.opened).toHaveLength(1);
    expect(onReturn).not.toHaveBeenCalled();

    await userEvent.click(await connectButton());
    await waitFor(() => expect(runtime.opened).toHaveLength(2));
    expect(onReturn).not.toHaveBeenCalled();
  });

  it.each([
    { beside: "nothing else", accounts: [] },
    { beside: "a request waiting for an owner", accounts: [WAITING_ACCOUNT] },
  ])(
    "opens a known GitHub user's account list once, beside $beside",
    async ({ accounts }) => {
      const { harness, runtime } = await mount(
        { ...knownUser(), accounts },
        "editor",
      );
      renderGithubWindow(harness);
      await screen.findByRole("dialog", { name: LIST });
      await settled(harness);
      expect(posted(harness)).toEqual([]);
      expect(runtime.opened).toEqual([]);

      await userEvent.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: LIST })).toBeNull(),
      );
      await expectFocused(await connectButton());
      await rereadThenFailAndRetry(harness);
      expect(screen.queryByRole("dialog", { name: LIST })).toBeNull();

      await userEvent.click(await connectButton());
      expect(await screen.findByRole("dialog", { name: LIST })).toBeTruthy();
    },
  );

  it.each([
    {
      why: "an owner on GitHub has the request and the person's GitHub user isn't known",
      accounts: [WAITING_ACCOUNT],
      seat: "editor" as const,
    },
    {
      why: "the person can't change the environment",
      accounts: [],
      seat: "viewer" as const,
    },
  ])("starts nothing while $why", async ({ accounts, seat }) => {
    const { harness, runtime } = await mount(newWorld(accounts), seat);
    renderGithubWindow(harness);
    // The row is up once the window's own read has answered.
    await screen.findByText("GitHub", { exact: true });
    await settled(harness);

    expect(screen.queryByRole("dialog", { name: LIST })).toBeNull();
    expect(posted(harness)).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it("starts once the right to edit is read after the services", async () => {
    const { harness, runtime } = await mount(newWorld([]), "fails");
    renderGithubWindow(harness);
    await screen.findByText("GitHub", { exact: true });
    await settled(harness);
    expect(connectorReturnSteps(harness, 0)).toEqual([]);

    answerSeat(harness, "editor");
    await act(() => rereadList(harness));
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await settled(harness);
    expect(runtime.opened).toHaveLength(1);
  });

  it("shows a trip already open and starts nothing over it", async () => {
    const { harness, runtime } = await mount(newWorld([]), "editor");
    const first = renderGithubWindow(harness);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    await settled(harness);
    first.close();
    const steps = connectorReturnSteps(harness, 0);

    renderGithubWindow(harness);
    await screen.findByText(WAITING_LINE);
    await settled(harness);
    expect(connectorReturnSteps(harness, 0)).toEqual(steps);
    expect(runtime.opened).toHaveLength(1);
  });

  it.each([
    { beside: "a connected account", account: githubAccount(1, {}) },
    {
      beside: "a request its owner has approved",
      account: APPROVED_ACCOUNT,
    },
  ])("starts beside $beside", async ({ account }) => {
    const { harness, runtime } = await mount(newWorld([account]), "editor");
    renderGithubWindow(harness);

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
  });

  it("starts nothing from a failed read, and once from the first good one", async () => {
    const { harness, runtime } = await mount(newWorld([]), "editor");
    const recover = failServices(harness);
    renderGithubWindow(harness);
    const refresh = await refreshAfterFailure(harness);
    await settled(harness);
    expect(connectorReturnSteps(harness, 0)).toEqual([]);

    recover();
    await userEvent.click(refresh);
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    await settled(harness);
    expect(runtime.opened).toHaveLength(1);
  });
});
