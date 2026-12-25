// First: registers the module mocks the card's real hooks need.
import {
  card,
  HOST_ID,
  mountHarness,
  renderInChat,
  REQUEST,
  SECRET,
  stamp,
  openCardSession,
  VALUE,
} from "./request-secret-card-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  authnAnswer,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  makeSecret,
  SECRET_1_ID,
  toListRow,
  VERSION_1_ID,
  VERSION_2_ID,
} from "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  OWNER_ACCESS,
  REQUEST_IDS,
  seatRequests,
} from "@/stores/chats/__tests__/request-test-support";

const session = openCardSession();

afterEach(() => {
  resetHostConnectionRegistryForTest();
});

const SANDBOX: RemoteHostDirectoryEntry = {
  ...mockRemoteHostEntry,
  kind: "remote",
  hostId: HOST_ID,
  owner: null,
  publicKey: "sandbox-key",
  relayFuseGrace: false,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
  sandbox: {
    state: "awake",
    frozen: false,
    profile: null,
    ownerTeamName: null,
    ownerTeamId: null,
  },
};

const ACME_LINE = "Saved to Acme › Secrets for all its sandboxes.";
const SAVED_LINE = "STRIPE_KEY is already saved in Acme.";
const ROLE_LINE = "Only an Admin or Editor of Acme can save this.";
const TELLING_LINE = "Saved. Telling the agent…";
const KEEP = "Keep the saved one";

const ACME_ID = "env-acme";
const PERSONAL_ID = "env-personal";
const secretsPath = (environmentId: string): string =>
  `/api/v3/environments/${environmentId}/secrets`;

interface Cloud {
  readonly harness: TeamPageHarness;
  /** What the list saves under the requested name, if anything. */
  saved: boolean;
  /** The holdings read answers a server failure. */
  listFails: boolean;
  /** Every other read of the list answers one. */
  otherListsFail: boolean;
  /** The environment's list of computers names the sandbox. */
  placed: boolean;
  /** The non-GET requests authn received. */
  readonly writes: () => { readonly route: string; readonly body: unknown }[];
  /** How many times who holds what was asked. */
  readonly holdingsReads: () => number;
}

interface CloudOptions {
  readonly principal: "team" | "personal";
  readonly mayWrite: boolean;
}

/** The host `HOST_ID`, a sandbox of Acme's or of Personal, over a cloud double. */
function sandboxCloud(options: CloudOptions): Cloud {
  return environmentCloud(options, SANDBOX);
}

/**
 * The same host as a computer, in an environment that gives its secrets to its
 * computers.
 */
function computerCloud(options: CloudOptions): Cloud {
  session().line.secretsUsable = true;
  return environmentCloud(options, null);
}

function environmentCloud(
  options: CloudOptions,
  sandbox: RemoteHostDirectoryEntry | null,
): Cloud {
  const team = options.principal === "team";
  const environmentId = team ? ACME_ID : PERSONAL_ID;
  const harness = mountHarness({
    "environment.status": () =>
      environmentStatusFixture({
        principal: team
          ? { kind: "team", teamName: "Acme" }
          : { kind: "personal" },
      }),
    "environment.list": () => ({
      environments: [
        {
          environmentId,
          ownerKind: team ? "organization" : "user",
          ownerId: team ? "team-a" : "user-me",
          roomId: "room-1",
          label: team ? "Acme" : "My environment",
          effectiveRole: team ? "editor" : "owner",
          kind: team ? "team" : "personal",
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
    "environment.host.list": () => ({
      hosts: cloud.placed ? [{ ...reachableHost, hostId: HOST_ID }] : [],
    }),
    "environment.readNow": () => ({ applied: true }),
  });
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => (hostId === HOST_ID ? sandbox : null),
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
  const cloud: Cloud = {
    harness,
    saved: false,
    listFails: false,
    otherListsFail: false,
    placed: true,
    writes: () =>
      harness.cloudRequests
        .filter((request) => request.method !== "GET")
        .map((request) => ({
          route: `${request.method} ${new URL(request.url).pathname}`,
          body: request.body,
        })),
    holdingsReads: () =>
      harness.cloudRequests.filter((request) =>
        request.url.includes("include=access,computers&omit=removed"),
      ).length,
  };
  const base = secretsPath(environmentId);
  harness.cloudResponses.set(`GET ${base}/capabilities`, () =>
    authnAnswer(200, {
      environmentSecretsWrite: options.mayWrite,
      environmentSecretsEnabled: true,
      ...(sandbox === null ? { environmentSecretsReachComputers: true } : {}),
      networkPolicy: { mode: "enforce", allow: [] },
    }),
  );
  harness.cloudResponses.set(`GET ${base}`, (request) => {
    const holdings = request.url.includes(
      "include=access,computers&omit=removed",
    );
    if (holdings ? cloud.listFails : cloud.otherListsFail) {
      return authnAnswer(500, {});
    }
    const secret = makeSecret({ name: SECRET.name, versionId: VERSION_2_ID });
    const row = holdings
      ? {
          ...toListRow(secret, true),
          ...(sandbox === null
            ? { heldBy: [], computerRelease: "released" }
            : { heldBy: [{ hostId: HOST_ID }] }),
        }
      : toListRow(secret, false);
    return authnAnswer(200, {
      secrets: cloud.saved ? [row] : [],
      removed: [],
    });
  });
  harness.cloudResponses.set(`POST ${base}/values`, () =>
    authnAnswer(201, {
      secretId: SECRET_1_ID,
      delivery: { sandboxes: 1, failed: 0 },
    }),
  );
  harness.cloudResponses.set(`PATCH ${base}/${SECRET_1_ID}`, () =>
    authnAnswer(200, {
      rotation: { rotationId: "rotation-1", versionId: "version-3" },
    }),
  );
  return cloud;
}

/** Acme's saves reach authn, which does `reached`, and get no answer. */
function loseSave(cloud: Cloud, reached: () => void): void {
  cloud.harness.cloudResponses.set(
    `POST ${secretsPath(ACME_ID)}/values`,
    () => {
      reached();
      throw new Error("The transport did not answer.");
    },
  );
}

/** The card's own read, asked again as its poll does. */
async function readHoldingsAgain(cloud: Cloud): Promise<void> {
  await cloud.harness.queryClient.refetchQueries({
    predicate: (query) => query.queryKey.includes("holdings"),
  });
}

/** How many times a list of Acme's secrets other than the card's was asked for. */
function otherListReads(cloud: Cloud): number {
  const lists = cloud.harness.cloudRequests.filter(
    ({ method, url }) =>
      method === "GET" && new URL(url).pathname === secretsPath(ACME_ID),
  );
  return lists.length - cloud.holdingsReads();
}

/** Draws the open request in the chat of the host the cloud describes. */
function openCard(harness: TeamPageHarness) {
  seatRequests(session(), OWNER_ACCESS, [REQUEST]);
  return renderInChat(harness, card(stamp(null)));
}

function field(): HTMLInputElement {
  const input = screen.getByLabelText("Value for STRIPE_KEY");
  if (!(input instanceof HTMLInputElement)) throw new Error("Expected a field");
  return input;
}

async function typeValue(): Promise<void> {
  await screen.findByLabelText("Value for STRIPE_KEY");
  fireEvent.change(field(), { target: { value: VALUE } });
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

/** The footer's and the field's buttons, by what they say. */
function buttons(): (string | null)[] {
  return screen.getAllByRole("button").map((entry) => entry.textContent);
}

function told() {
  return session().sent.filter((frame) => frame.kind === "requestSecretSaved");
}

function provided() {
  return session().sent.filter(
    (frame) => frame.kind === "requestProvideSecret",
  );
}

async function hostIsTold(environmentId: string): Promise<void> {
  await waitFor(() =>
    expect(told()).toEqual([
      expect.objectContaining({ requestId: REQUEST.id, environmentId }),
    ]),
  );
}

function acceptTold(): void {
  act(() => {
    session()
      .callbacks()
      .onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        clientActionId: told()[0].clientActionId,
        action: "requestSecretSaved",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
  });
}

/** Everything the app could still be holding the typed value in. */
function held(harness: TeamPageHarness): string {
  const state = session().handle.store.getState();
  return JSON.stringify([
    harness.queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
    harness.queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
    state.pendingActions,
    state.acceptedActions,
    state.errorNotices,
    session().sent,
    document.body.innerHTML,
    Array.from(document.querySelectorAll("input"), (input) => input.value),
  ]);
}

describe("a secret saved from a sandbox's chat", () => {
  it("saves the typed value at the cloud, to the chat's environment, then tells the host without it", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    openCard(cloud.harness);
    await screen.findByText(ACME_LINE);
    await typeValue();

    fireEvent.click(button("Save"));

    await hostIsTold(ACME_ID);
    expect(cloud.writes()).toEqual([
      {
        route: `POST ${secretsPath(ACME_ID)}/values`,
        body: { name: SECRET.name, value: VALUE, destinationPatterns: [] },
      },
    ]);
    expect(provided()).toEqual([]);
    expect(screen.getByRole("status").textContent).toContain(TELLING_LINE);
    acceptTold();
    expect(field().value).toBe("");
    expect(held(cloud.harness)).not.toContain(VALUE);
  });

  it("sends one write for two quick presses", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    const reached = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    cloud.harness.cloudResponses.set(
      `POST ${secretsPath(ACME_ID)}/values`,
      async () => {
        reached.resolve();
        await answer.promise;
        return authnAnswer(201, {
          secretId: SECRET_1_ID,
          delivery: { sandboxes: 1, failed: 0 },
        });
      },
    );
    openCard(cloud.harness);
    await typeValue();

    await holdingNotifications(async () => {
      fireEvent.click(button("Save"));
      await reached.promise;
      fireEvent.click(button("Save"));
      answer.resolve();
    });

    await hostIsTold(ACME_ID);
    expect(cloud.writes()).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers Replace and Keep when the name is taken, and Replace sends the version the list named", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    cloud.harness.cloudResponses.set(
      `POST ${secretsPath(ACME_ID)}/values`,
      () => {
        cloud.saved = true;
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "STRIPE_KEY is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      },
    );
    openCard(cloud.harness);
    await typeValue();

    fireEvent.click(button("Save"));

    await screen.findByText(SAVED_LINE);
    await waitFor(() =>
      expect(button("Replace").hasAttribute("disabled")).toBe(false),
    );
    expect(button(KEEP)).toBeDefined();
    expect(field().value).toBe(VALUE);
    expect(told()).toEqual([]);

    fireEvent.click(button("Replace"));

    await hostIsTold(ACME_ID);
    expect(cloud.writes().at(-1)).toEqual({
      route: `PATCH ${secretsPath(ACME_ID)}/${SECRET_1_ID}`,
      body: { value: VALUE, expectedVersionId: VERSION_2_ID },
    });
    expect(cloud.writes()).toHaveLength(2);
    expect(held(cloud.harness)).not.toContain(VALUE);
  });

  it("writes nothing for Keep, and tells the host", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    cloud.saved = true;
    openCard(cloud.harness);
    await screen.findByText(SAVED_LINE);

    fireEvent.click(button(KEEP));

    await hostIsTold(ACME_ID);
    expect(cloud.writes()).toEqual([]);
    expect(provided()).toEqual([]);
  });

  it.each([
    {
      answered: "is refused",
      post: () =>
        authnAnswer(422, {
          code: "invalid_request",
          message: "That name is reserved.",
        }),
      line: "That name is reserved.",
    },
    {
      answered: "gets no answer",
      post: () => {
        throw new Error("The transport did not answer.");
      },
      line: "Couldn't confirm STRIPE_KEY was saved. Try again.",
    },
  ])(
    "keeps the typed value and says why when the save $answered",
    async ({ post, line }) => {
      const cloud = sandboxCloud({ principal: "team", mayWrite: true });
      cloud.harness.cloudResponses.set(
        `POST ${secretsPath(ACME_ID)}/values`,
        post,
      );
      openCard(cloud.harness);
      await typeValue();

      fireEvent.click(button("Save"));

      expect((await screen.findByRole("alert")).textContent).toBe(line);
      expect(field().value).toBe(VALUE);
      expect(told()).toEqual([]);
    },
  );

  it("tells the host of a save whose answer was lost, from one read of the whole list", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    loseSave(cloud, () => {
      cloud.saved = true;
    });
    openCard(cloud.harness);
    await typeValue();
    expect(otherListReads(cloud)).toBe(0);

    fireEvent.click(button("Save"));

    await hostIsTold(ACME_ID);
    expect(cloud.writes()).toHaveLength(1);
    expect(otherListReads(cloud)).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells the host of a save whose answer was lost when only the card's own read shows it", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    const sent = Promise.withResolvers<void>();
    const lost = Promise.withResolvers<void>();
    cloud.harness.cloudResponses.set(
      `POST ${secretsPath(ACME_ID)}/values`,
      async () => {
        cloud.saved = true;
        sent.resolve();
        await lost.promise;
        throw new Error("The transport did not answer.");
      },
    );
    cloud.otherListsFail = true;
    openCard(cloud.harness);
    await typeValue();
    fireEvent.click(button("Save"));
    await sent.promise;
    await act(() => readHoldingsAgain(cloud));

    lost.resolve();

    await hostIsTold(ACME_ID);
    expect(otherListReads(cloud)).toBe(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("doesn't take a name the card had read by the press for the save whose answer was lost", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    loseSave(cloud, () => undefined);
    openCard(cloud.harness);
    await typeValue();
    const asked = cloud.holdingsReads();

    await holdingNotifications(async () => {
      cloud.saved = true;
      await readHoldingsAgain(cloud);
      expect(cloud.holdingsReads()).toBe(asked + 1);
      fireEvent.click(button("Save"));
    });

    await waitFor(() => expect(otherListReads(cloud)).toBe(1));
    await screen.findByText(SAVED_LINE);
    await waitFor(() =>
      expect(button(KEEP).hasAttribute("disabled")).toBe(false),
    );
    expect(cloud.writes()).toHaveLength(1);
    expect(told()).toEqual([]);
  });

  it("doesn't confirm a save while an earlier press sent another value and got no answer", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    loseSave(cloud, () => undefined);
    openCard(cloud.harness);
    await typeValue();
    fireEvent.click(button("Save"));
    await screen.findByRole("alert");
    loseSave(cloud, () => {
      cloud.saved = true;
    });
    fireEvent.change(field(), { target: { value: `${VALUE}-2` } });
    await waitFor(() =>
      expect(button("Save").hasAttribute("disabled")).toBe(false),
    );

    fireEvent.click(button("Save"));

    await screen.findByText(SAVED_LINE);
    await waitFor(() =>
      expect(button(KEEP).hasAttribute("disabled")).toBe(false),
    );
    expect(cloud.writes()).toHaveLength(2);
    expect(told()).toEqual([]);
  });

  it("gives a plain member no field, and Keep once the list shows the name", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: false });
    openCard(cloud.harness);
    await screen.findByText(ROLE_LINE);
    expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
    expect(buttons()).toEqual(["Skip"]);

    cloud.saved = true;
    await act(() => cloud.harness.queryClient.invalidateQueries());

    await screen.findByText(SAVED_LINE);
    expect(screen.queryByText(ROLE_LINE)).toBeNull();
    expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
    expect(buttons()).toEqual([KEEP, "Skip"]);
  });

  it("asks again with Retry after a read that failed", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    cloud.listFails = true;
    openCard(cloud.harness);
    await screen.findByText(
      "Couldn't check whether STRIPE_KEY is already saved.",
    );
    expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
    const asked = cloud.holdingsReads();

    cloud.listFails = false;
    fireEvent.click(button("Retry"));

    expect(await screen.findByText(ACME_LINE)).toBeDefined();
    expect(cloud.holdingsReads()).toBe(asked + 1);
  });

  it("finds a new sandbox with Retry when the team's list was read before it was on it", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    cloud.placed = false;
    openCard(cloud.harness);
    await screen.findByText("Couldn't check where this is saved.");

    cloud.placed = true;
    fireEvent.click(button("Retry"));

    expect(await screen.findByText(ACME_LINE)).toBeDefined();
  });

  it("keeps saying it is telling the agent while the connection is lost", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    cloud.saved = true;
    openCard(cloud.harness);
    await screen.findByText(SAVED_LINE);
    fireEvent.click(button(KEEP));
    expect(screen.getByRole("status").textContent).toContain(TELLING_LINE);

    act(() => {
      session()
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
    });

    expect(screen.getByRole("status").textContent).toContain(TELLING_LINE);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("still skips with no value", async () => {
    const cloud = sandboxCloud({ principal: "team", mayWrite: true });
    openCard(cloud.harness);
    await typeValue();

    fireEvent.click(button("Skip"));

    expect(provided()).toEqual([
      expect.objectContaining({ requestId: REQUEST.id, value: null }),
    ]);
    expect(cloud.writes()).toEqual([]);
    expect(told()).toEqual([]);
  });

  it("saves to Personal from a window on the person's own computer", async () => {
    const cloud = sandboxCloud({ principal: "personal", mayWrite: true });
    openCard(cloud.harness);

    expect(
      await screen.findByText(
        "Saved to Personal › Secrets for all its sandboxes.",
      ),
    ).toBeDefined();
    expect(field().value).toBe("");
  });

  it("never changes Personal from a window whose host is a team's computer", async () => {
    const cloud = sandboxCloud({ principal: "personal", mayWrite: true });
    // The registry says the window's own computer belongs to a team.
    vi.spyOn(cloud.harness.auth, "fetchRegisteredHosts").mockResolvedValue({
      hosts: [
        {
          hostId: mockLocalHostEntry.hostId,
          displayName: mockLocalHostEntry.label,
          platform: "darwin",
          kind: "personal",
          publicKey: "team-window-key",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatePolicy: "manual",
          owner: { kind: "team", id: "team-a", name: "Alpha" },
          status: {
            connectivity: "connectable",
            viewerReachability: "ok",
            clientCloud: "ok",
            updateState: "current",
            appVersion: null,
            lastSeenAt: null,
          },
        },
      ],
    });
    openCard(cloud.harness);

    await screen.findByText(
      "Open this chat on your own computer to save this in Personal.",
    );
    expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
    expect(buttons()).toEqual(["Skip"]);
  });
});

/** The host `HOST_ID` as a computer, whose environment `principal` names. */
function computer(principal: () => "none" | "personal" | "unread") {
  return mountHarness({
    "environment.status": () => {
      const now = principal();
      if (now === "unread") throw new Error("The host did not answer.");
      return environmentStatusFixture({
        principal: now === "none" ? null : { kind: "personal" },
      });
    },
    "environment.list": () => ({
      environments: [
        {
          environmentId: PERSONAL_ID,
          ownerKind: "user",
          ownerId: "user-me",
          roomId: "room-1",
          label: "My environment",
          effectiveRole: "owner",
          kind: "personal",
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
  });
}

describe("a secret asked for on a computer", () => {
  it.each([null, false])(
    "shows only Skip, and asks for none of the secrets, in an environment whose secrets its programs don't get (usable: %s)",
    async (usable) => {
      session().line.secretsUsable = usable;
      const harness = computer(() => "personal");
      openCard(harness);

      await screen.findByText(
        "Agents on this computer can't use a secret from Personal yet.",
      );
      expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
      expect(buttons()).toEqual(["Skip"]);
      expect(
        harness.cloudRequests.filter(({ url }) => url.includes("/secrets")),
      ).toEqual([]);
    },
  );

  it("saves the typed value at the cloud once its programs get the environment's secrets, then tells the host without it", async () => {
    const cloud = computerCloud({ principal: "team", mayWrite: true });
    openCard(cloud.harness);
    await screen.findByText(
      "Saved to Acme › Secrets for all its sandboxes and computers. Anyone who can run work on one of its computers can read it.",
    );
    await typeValue();

    fireEvent.click(button("Save"));

    await hostIsTold(ACME_ID);
    expect(cloud.writes()).toEqual([
      {
        route: `POST ${secretsPath(ACME_ID)}/values`,
        body: { name: SECRET.name, value: VALUE, destinationPatterns: [] },
      },
    ]);
    expect(provided()).toEqual([]);
    acceptTold();
    expect(held(cloud.harness)).not.toContain(VALUE);
  });

  it("offers a plain member Keep for a name its programs get, and writes nothing for it", async () => {
    const cloud = computerCloud({ principal: "team", mayWrite: false });
    cloud.saved = true;
    openCard(cloud.harness);
    await screen.findByText(SAVED_LINE);
    expect(buttons()).toEqual([KEEP, "Skip"]);

    fireEvent.click(button(KEEP));

    await hostIsTold(ACME_ID);
    expect(cloud.writes()).toEqual([]);
  });

  it("asks again with Retry when the host's place couldn't be read", async () => {
    let now: "none" | "unread" = "unread";
    openCard(computer(() => now));
    await screen.findByText("Couldn't check where this is saved.");

    now = "none";
    fireEvent.click(button("Retry"));

    expect(
      await screen.findByText("Saved to Settings › Secrets."),
    ).toBeDefined();
  });

  it("shows the card afresh when the host says it saves elsewhere now", async () => {
    let now: "none" | "personal" = "none";
    openCard(computer(() => now));
    await screen.findByText("Saved to Settings › Secrets.");
    await typeValue();
    fireEvent.click(button("Save"));

    now = "personal";
    act(() => {
      session()
        .callbacks()
        .onActionAck({
          kind: "actionAck",
          hasBinaryPayload: false,
          ...REQUEST_IDS,
          clientActionId: provided()[0].clientActionId,
          action: "requestProvideSecret",
          status: "rejected",
          reason: "This machine has just joined an environment. Try again.",
          code: "SECRET_PLACE_CHANGED",
          backgroundStopTaskIds: [],
          token: null,
        });
    });

    expect(
      await screen.findByText(
        "Agents on this computer can't use a secret from Personal yet.",
      ),
    ).toBeDefined();
    expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
  });
});
