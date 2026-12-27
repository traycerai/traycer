/**
 * The account a trigger's form names, where the service's triggers come with
 * none: the name the Connectors list of the bot's environment shows for it.
 */
import { waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  authnHostRowFixture,
  installOwnEnvironmentTransport,
  jsonResponse,
  signInOwnEnvironment,
  type OwnEnvironmentTransport,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  BASE,
  BOT_HOST,
  GITHUB,
  botComputer,
  createServer,
  endTriggersTest,
  mount,
  openService,
  startTriggersTest,
} from "./bot-triggers-test-support";
import { PROJECTS, SENTRY_FORM } from "./sentry-trigger-test-support";

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => null,
}));

const ENVIRONMENT = "env-team-a";
const INSTALL = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OTHER_INSTALL = "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";

const directory = {
  environments: [
    {
      environmentId: ENVIRONMENT,
      ownerKind: "organization",
      ownerId: "team-1",
      roomId: "room-1",
      label: "Team",
      effectiveRole: "owner",
      kind: "team",
      hostCount: 1,
      providerHandle: null,
    },
  ],
};

let transport: OwnEnvironmentTransport;
/** The account label the list gives each install it names. */
let labels: ReadonlyArray<readonly [string, string | null]>;

function connectorServices(): Response {
  return jsonResponse(200, {
    connectors: [
      {
        catalogueId: "sentry",
        tools: null,
        events: {
          status: "connected",
          installs: labels.map(([id, vendorAccountLabel]) => ({
            id,
            environmentId: ENVIRONMENT,
            provider: "sentry",
            vendorAccountId: "acme",
            vendorAccountLabel,
            botAddress: null,
            status: "connected",
            statusReason: null,
          })),
        },
        actionSnapshot: {
          tools: null,
          install: {
            installKey: labels.at(0)?.[0] ?? INSTALL,
            ownershipGeneration: "1c2d3e4f-5a6b-4c5d-8e6f-708192a3b4c5",
            credentialRevision: 1,
          },
        },
      },
    ],
  });
}

function listReads(): number {
  return transport.requests.filter((request) =>
    request.url.pathname.endsWith("/connector-services"),
  ).length;
}

beforeEach(async () => {
  startTriggersTest();
  labels = [];
  transport = installOwnEnvironmentTransport((request) => {
    const path = request.url.pathname;
    if (path === "/api/environments") return jsonResponse(200, directory);
    if (path.endsWith("/hosts")) {
      return jsonResponse(200, {
        hosts: [authnHostRowFixture({ hostId: BOT_HOST })],
      });
    }
    if (path.endsWith("/members")) {
      return jsonResponse(200, { viewer: { effectiveRole: "editor" } });
    }
    if (path.endsWith("/connector-services")) return connectorServices();
    return undefined;
  }, directory);
  await signInOwnEnvironment(botComputer().runtime);
  useAuthStore.setState({
    shareableTeams: [{ teamId: "team-1", slug: "team-a", avatarUrl: null }],
  });
  recordNegotiatedHostMethods(BOT_HOST, ["environment.status"]);
});

afterEach(() => {
  endTriggersTest();
  transport.restore();
  resetNegotiatedManifests();
});

async function openSentry() {
  const queryClient = mount(createServer({ options: PROJECTS }), {
    ...BASE,
    services: [{ ...SENTRY_FORM, installKey: INSTALL }],
  });
  return { queryClient, form: await openService("Sentry") };
}

describe("the account a trigger's form names", () => {
  it("is the name the Connectors list shows for the install", async () => {
    labels = [[INSTALL, "Acme"]];

    const { form } = await openSentry();

    expect(within(form).getByText("Sentry")).toBeTruthy();
    expect(await within(form).findByText("Acme")).toBeTruthy();
  });

  it.each<{
    readonly when: string;
    readonly listed: ReadonlyArray<readonly [string, string | null]>;
  }>([
    {
      when: "names another install only",
      listed: [[OTHER_INSTALL, "Other"]],
    },
    { when: "gives the install no label", listed: [[INSTALL, null]] },
  ])("is left out when the list $when", async ({ listed }) => {
    labels = listed;

    const { queryClient, form } = await openSentry();
    const title = within(form).getByText("Sentry").parentElement;
    // The answer is in once no read is under way.
    await waitFor(() => {
      expect(listReads()).toBeGreaterThan(0);
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(title?.textContent).toBe("Sentry");
  });

  it("is the service's own where it has one, and the list isn't read", async () => {
    const queryClient = mount(createServer({}), {
      ...BASE,
      services: [GITHUB],
    });

    const form = await openService("GitHub (acme-org)");

    expect(within(form).getByText("acme-org")).toBeTruthy();
    // Finding the list starts with reading where the bot's computer is, which
    // is under way as soon as the form is drawn.
    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .filter(
          ({ queryKey, state }) =>
            queryKey[0] !== "bot-connector-settings" &&
            (state.fetchStatus !== "idle" || state.dataUpdatedAt > 0),
        )
        .map(({ queryKey }) => queryKey),
    ).toEqual([]);
  });
});
