import { withHeldConnectorNotifications } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  TEAM_TEST_VIEWER,
  controlTeamSignIn,
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { environmentQueryKeys } from "@/lib/query-keys";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import {
  GITHUB_CONNECT_COPY,
  GITHUB_UNLINK_COST,
  type GithubPersonLink,
} from "@traycer/protocol/environment/connector-installs";
import { notifyManager } from "@tanstack/react-query";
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
import { DevicesSessionsPanel } from "../devices-sessions-panel";
import { GithubPersonSection } from "../github-person-section";

const LINK_PATH = "/api/v3/user/github/link";
const VERSION = "1".repeat(64);
const MOVED_VERSION = "2".repeat(64);
const HEADING = "GitHub for bots and sandboxes";
const LOAD_FAILED = "Couldn't load your GitHub account.";

type Answer = EnvironmentTransportAnswer | Promise<EnvironmentTransportAnswer>;

/** What the cloud answers on the link's path; a test moves these as the server would. */
interface LinkCloud {
  read: () => Answer;
  unlink: () => Answer;
}

function answer(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function linkAnswer(link: GithubPersonLink | null): EnvironmentTransportAnswer {
  return answer(200, { link });
}

const LINKED = linkAnswer({ login: "octocat", version: VERSION });
const NOT_LINKED = linkAnswer(null);
const UNLINKED = answer(200, { unlinked: true });
const CHANGED = answer(409, { code: "revision_conflict" });
const BROKEN = answer(500, {});

/** A cloud holding a link, which a successful Unlink removes. */
function linkedCloud(): LinkCloud {
  const cloud: LinkCloud = {
    read: () => LINKED,
    unlink: () => {
      cloud.read = () => NOT_LINKED;
      return UNLINKED;
    },
  };
  return cloud;
}

function mount(cloud: LinkCloud): TeamPageHarness {
  const harness = mountSignedInTeamPage(poolSource("editor"), {});
  harness.cloudResponses.set(`GET ${LINK_PATH}`, () => cloud.read());
  harness.cloudResponses.set(`DELETE ${LINK_PATH}`, () => cloud.unlink());
  return harness;
}

function renderSection(cloud: LinkCloud) {
  const harness = mount(cloud);
  const view = render(<GithubPersonSection />, { wrapper: harness.Wrapper });
  return { harness, view };
}

function requests(harness: TeamPageHarness, method: "GET" | "DELETE") {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === method && new URL(request.url).pathname === LINK_PATH,
  );
}

/** The link read has answered and the section has been told. */
async function answeredRead(harness: TeamPageHarness): Promise<void> {
  await waitFor(() => expect(requests(harness, "GET")).not.toEqual([]));
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  await notified();
}

/** What the queries have told their observers so far has been drawn. */
function notified(): Promise<void> {
  return act(
    () => new Promise<void>((resolve) => notifyManager.schedule(resolve)),
  );
}

function section(): HTMLElement | null {
  return screen.queryByRole("region", { name: HEADING });
}

function unlinkButton(): Promise<HTMLElement> {
  return screen.findByRole("button", { name: "Unlink" });
}

/** Presses the section's Unlink and returns the question it opens. */
async function askToUnlink(): Promise<HTMLElement> {
  fireEvent.click(await unlinkButton());
  return screen.findByRole("dialog");
}

function confirmIn(dialog: HTMLElement): HTMLElement {
  return within(dialog).getByRole("button", { name: "Unlink" });
}

afterEach(() => {
  cleanup();
  useSettingsEnvironmentPickStore.getState().setPick(null);
  resetTeamPageHarness();
});

describe("<GithubPersonSection />", () => {
  it("shows the linked login with Unlink under its heading", async () => {
    renderSection(linkedCloud());

    const region = await screen.findByRole("region", { name: HEADING });

    expect(within(region).getByText("@octocat")).toBeDefined();
    expect(
      within(region).getByRole("button", { name: "Unlink" }),
    ).toBeDefined();
  });

  it("calls a link without a login GitHub account and asks to unlink GitHub", async () => {
    const cloud = linkedCloud();
    cloud.read = () => linkAnswer({ login: null, version: VERSION });
    renderSection(cloud);

    expect(await screen.findByText("GitHub account")).toBeDefined();
    fireEvent.click(await unlinkButton());

    expect(
      await screen.findByRole("dialog", { name: "Unlink GitHub?" }),
    ).toBeDefined();
  });

  it("shows the link while a team's environment is chosen", async () => {
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: "env-a" });
    renderSection(linkedCloud());

    expect(await screen.findByText("@octocat")).toBeDefined();
  });

  it("shows nothing while the link is being read", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cloud = linkedCloud();
    cloud.read = () => held.promise;
    const { harness, view } = renderSection(cloud);

    await waitFor(() => expect(requests(harness, "GET")).toHaveLength(1));

    expect(view.container.childElementCount).toBe(0);
    held.resolve(LINKED);
    expect(await screen.findByText("@octocat")).toBeDefined();
  });

  it.each([
    { state: "the person has no link", read: NOT_LINKED },
    {
      state: "the server has no such read",
      read: answer(404, { code: "not_found" }),
    },
  ])("shows nothing when $state", async ({ read }) => {
    const cloud = linkedCloud();
    cloud.read = () => read;
    const { harness, view } = renderSection(cloud);

    await answeredRead(harness);

    expect(view.container.childElementCount).toBe(0);
  });

  it("keeps saying a failed read failed while Try again reads again", async () => {
    const cloud = linkedCloud();
    cloud.read = () => BROKEN;
    const { harness } = renderSection(cloud);

    expect((await screen.findByRole("alert")).textContent).toBe(LOAD_FAILED);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    cloud.read = () => held.promise;
    const retry = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    await waitFor(() => expect(requests(harness, "GET")).toHaveLength(2));
    await notified();

    expect(screen.getByRole("alert").textContent).toBe(LOAD_FAILED);
    expect(retry.hasAttribute("disabled")).toBe(true);
    held.resolve(LINKED);
    expect(await screen.findByText("@octocat")).toBeDefined();
    expect(screen.queryByText(LOAD_FAILED)).toBeNull();
    expect(requests(harness, "GET")).toHaveLength(2);
  });

  it("sends the Unlink only once confirmed, with the link's version, and then goes even if the reread fails", async () => {
    const cloud = linkedCloud();
    cloud.unlink = () => {
      cloud.read = () => BROKEN;
      return UNLINKED;
    };
    const { harness } = renderSection(cloud);

    const dialog = await askToUnlink();
    expect(
      screen.getByRole("dialog", { name: "Unlink @octocat?" }),
    ).toBeDefined();
    expect(within(dialog).getByText(GITHUB_UNLINK_COST)).toBeDefined();
    expect(requests(harness, "DELETE")).toEqual([]);
    fireEvent.click(confirmIn(dialog));

    await waitFor(() => expect(requests(harness, "GET")).toHaveLength(2));
    await answeredRead(harness);
    expect(section()).toBeNull();
    expect(requests(harness, "DELETE").map((request) => request.body)).toEqual([
      { version: VERSION },
    ]);
  });

  it("says in the question which environments Unlink ends", async () => {
    const cloud = linkedCloud();
    cloud.read = () =>
      linkAnswer({
        login: "octocat",
        version: VERSION,
        environments: { names: ["Personal", "return-proof-1220"], count: 2 },
      });
    renderSection(cloud);

    const dialog = await askToUnlink();

    expect(
      within(dialog).getByText(
        "Bots and sandboxes in Personal and return-proof-1220 lose access through it.",
      ),
    ).toBeDefined();
  });

  it("sends one request for two presses on the confirmation", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cloud = linkedCloud();
    cloud.unlink = () => {
      cloud.read = () => NOT_LINKED;
      return held.promise;
    };
    const { harness } = renderSection(cloud);
    const confirm = confirmIn(await askToUnlink());

    await withHeldConnectorNotifications(async () => {
      act(() => {
        fireEvent.click(confirm);
        fireEvent.click(confirm);
      });
      await waitFor(() => expect(requests(harness, "DELETE")).not.toEqual([]));
      held.resolve(UNLINKED);
    });

    await waitFor(() => expect(section()).toBeNull());
    expect(requests(harness, "DELETE")).toHaveLength(1);
  });

  /** Reads of this person's and another's, marked as read before an Unlink. */
  function seedReads(harness: TeamPageHarness) {
    const reached = [
      connectorServicesScopeKey("env-a", TEAM_TEST_VIEWER),
      connectorServicesScopeKey("env-b", TEAM_TEST_VIEWER),
      ["bot-connector-settings", "seeded"],
      ["auth", "sandbox-grants", "seeded"],
    ];
    const someoneElses = connectorServicesScopeKey("env-a", "someone-else");
    for (const queryKey of [...reached, someoneElses]) {
      // Nothing observes these, and the harness collects such entries at once.
      harness.queryClient.setQueryDefaults(queryKey, { gcTime: Infinity });
      harness.queryClient.setQueryData(queryKey, "read before the Unlink");
    }
    const invalidated = (queryKey: readonly unknown[]) =>
      harness.queryClient.getQueryState(queryKey)?.isInvalidated;
    return {
      reached: () => reached.map(invalidated),
      someoneElses: () => invalidated(someoneElses),
    };
  }

  it.each([
    { when: "with the section open", leaves: false },
    { when: "after the person left", leaves: true },
  ])(
    "rereads everything the link reaches after an Unlink answered $when, for this person only",
    async ({ leaves }) => {
      const held = Promise.withResolvers<EnvironmentTransportAnswer>();
      const cloud = linkedCloud();
      cloud.unlink = () => held.promise;
      const { harness, view } = renderSection(cloud);
      const reads = seedReads(harness);
      fireEvent.click(confirmIn(await askToUnlink()));
      await waitFor(() => expect(requests(harness, "DELETE")).toHaveLength(1));

      if (leaves) view.unmount();
      cloud.read = () => NOT_LINKED;
      held.resolve(UNLINKED);

      await waitFor(() =>
        expect(reads.reached()).toEqual([true, true, true, true]),
      );
      expect(reads.someoneElses()).toBe(false);
    },
  );

  it("rereads none of it when the sign-in changed before the Unlink answered", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cloud = linkedCloud();
    cloud.unlink = () => held.promise;
    const harness = mount(cloud);
    const signIn = controlTeamSignIn(harness);
    render(<GithubPersonSection />, { wrapper: harness.Wrapper });
    const reads = seedReads(harness);
    fireEvent.click(confirmIn(await askToUnlink()));
    await waitFor(() => expect(requests(harness, "DELETE")).toHaveLength(1));

    signIn.switchTo("another-user");
    held.resolve(UNLINKED);

    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(reads.reached()).toEqual([false, false, false, false]);
  });

  it("says the connection changed when refused as changed, and reads the link again", async () => {
    const cloud = linkedCloud();
    cloud.unlink = () => {
      cloud.read = () => linkAnswer({ login: "hubot", version: MOVED_VERSION });
      return CHANGED;
    };
    const { harness } = renderSection(cloud);

    fireEvent.click(confirmIn(await askToUnlink()));

    expect((await screen.findByRole("alert")).textContent).toBe(
      GITHUB_CONNECT_COPY.changed,
    );
    expect(screen.getByText("@hubot")).toBeDefined();
    expect(requests(harness, "GET")).toHaveLength(2);
  });

  it("goes when the reread after a refusal finds no link, and shows a later link without the message", async () => {
    const cloud = linkedCloud();
    cloud.unlink = () => {
      cloud.read = () => NOT_LINKED;
      return CHANGED;
    };
    const { harness } = renderSection(cloud);

    fireEvent.click(confirmIn(await askToUnlink()));

    await waitFor(() => expect(requests(harness, "GET")).toHaveLength(2));
    await answeredRead(harness);
    expect(section()).toBeNull();

    cloud.read = () => linkAnswer({ login: "hubot", version: MOVED_VERSION });
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: environmentQueryKeys.githubPersonLink(TEAM_TEST_VIEWER),
      }),
    );

    expect(await screen.findByText("@hubot")).toBeDefined();
    expect(screen.queryByText(GITHUB_CONNECT_COPY.changed)).toBeNull();
  });

  it("keeps the link and says the Unlink failed when the reread fails too", async () => {
    const cloud = linkedCloud();
    cloud.unlink = () => {
      cloud.read = () => BROKEN;
      return BROKEN;
    };
    const { harness } = renderSection(cloud);

    fireEvent.click(confirmIn(await askToUnlink()));

    expect((await screen.findByRole("alert")).textContent).toBe(
      GITHUB_CONNECT_COPY.unlinkFailed,
    );
    expect(requests(harness, "GET")).toHaveLength(2);
    expect(screen.getByText("@octocat")).toBeDefined();
    expect(screen.queryByText(LOAD_FAILED)).toBeNull();
  });

  it("closes the question and sends nothing when the link changes under it", async () => {
    const cloud = linkedCloud();
    const { harness } = renderSection(cloud);
    await askToUnlink();

    cloud.read = () => linkAnswer({ login: "octocat", version: MOVED_VERSION });
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: environmentQueryKeys.githubPersonLink(TEAM_TEST_VIEWER),
      }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests(harness, "DELETE")).toEqual([]);
  });

  it("returns the keyboard to Unlink after Cancel", async () => {
    renderSection(linkedCloud());
    const opener = await unlinkButton();

    const dialog = await askToUnlink();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("comes before the signed-in sessions on the Sessions page", async () => {
    const harness = mount(linkedCloud());
    render(<DevicesSessionsPanel />, { wrapper: harness.Wrapper });
    await screen.findByRole("region", { name: HEADING });

    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual([HEADING, "Signed-in sessions"]);
  });

  it("keeps the keyboard on Sessions once an Unlink removes the section", async () => {
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cloud = linkedCloud();
    cloud.unlink = () => {
      cloud.read = () => NOT_LINKED;
      return held.promise;
    };
    const harness = mount(cloud);
    render(<DevicesSessionsPanel />, { wrapper: harness.Wrapper });

    fireEvent.click(confirmIn(await askToUnlink()));
    const sessions = screen.getByRole("group", { name: "Sessions" });
    await waitFor(() => expect(document.activeElement).toBe(sessions));
    held.resolve(UNLINKED);

    await waitFor(() => expect(section()).toBeNull());
    expect(document.activeElement).toBe(sessions);
  });
});
