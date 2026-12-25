import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_ASKED_MINE,
  LINEAR_ASKED_THEIRS,
  LINEAR_CONNECTED,
  LINEAR_LINK_LATER,
  LINEAR_NO_TEAMS,
  linearService,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { SELECTED_TOOLS_SERVER_ID } from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  DIRECTORY_URL,
  jsonResponse,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  ENVIRONMENT_ID,
  environmentAnswer,
  harness,
  installLiveHarness,
  PERSONAL_ID,
  proposalDirectory,
  renderFocusedConnectorLive,
  renderLive,
  serveDirectory,
} from "./connector-proposal-live-test-support";
import {
  TEAM_LABEL,
  teamDirectory,
} from "./connector-proposal-live-approval-test-support";

installLiveHarness();

const LINK_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connectors/linear/admin-link`;
const ADDRESS = "https://app.example.test/linear-admin/made-up-secret-token";
const NEEDS = "Needs a Linear admin · Acme";
const WAITING = "Waiting for a Linear admin · Acme";
const NO_TEAMS = "Connected · Acme · No Linear teams yet";
const CONNECTED = "Connected · Acme";
const INSTALL = {
  installKey: "22222222-2222-4222-8222-222222222222",
  ownershipGeneration: "33333333-3333-4333-8333-333333333333",
  credentialRevision: 1,
};

const clipboard = vi.fn<(text: string) => Promise<void>>();
const openLink = vi.fn<(url: string) => Promise<void>>();
let focused = true;

beforeEach(() => {
  focused = true;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  // Without it the text is written once it has arrived.
  vi.stubGlobal("ClipboardItem", undefined);
  clipboard.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: clipboard },
  });
  harness.openLink = openLink.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
  harness.openLink = () => Promise.resolve();
});

/**
 * A `teammate` may change connectors, in a chat their window's computer holds
 * as another's.
 */
type Reader = "personal" | "editor" | "teammate" | "viewer" | "reads the chat";

function directoryOf(reader: Reader): EnvironmentListResponseV11 {
  if (reader === "personal") return proposalDirectory;
  return teamDirectory(reader === "viewer" ? "viewer" : "editor");
}

interface LinearCard {
  /** What Linear stands as from the next read on. */
  state: LinearState;
  /** The environments, and so the person's right, aren't read until then. */
  readonly tellRight: () => void;
  /** What the next write is answered with; null takes it as the server would. */
  refuse: number | null;
  readonly writes: () => readonly { method: string; body: unknown }[];
}

function sentBody(body: string): unknown {
  const sent: unknown = JSON.parse(body);
  return sent;
}

function linearRead(environmentId: string, state: LinearState): Response {
  return jsonResponse(200, {
    connectors: [
      linearService(
        {
          environmentId,
          tools: {
            serverId: SELECTED_TOOLS_SERVER_ID,
            updatedAt: "2026-12-12T08:30:00.000Z",
          },
          install: INSTALL,
        },
        state,
      ),
    ],
  });
}

function mountLinearCard(reader: Reader, state: LinearState): LinearCard {
  const card = mountUntoldCard(reader, state);
  card.tellRight();
  return card;
}

/** The card while the person's right is still being read. */
function mountUntoldCard(reader: Reader, state: LinearState): LinearCard {
  const right = Promise.withResolvers<void>();
  const card: LinearCard = {
    state,
    tellRight: right.resolve,
    refuse: null,
    writes: () =>
      (harness.transport?.requests ?? [])
        .filter(({ url }) => url.pathname === LINK_PATH)
        .map(({ method, body }) => ({
          method,
          body: typeof body === "string" ? sentBody(body) : body,
        })),
  };
  harness.servicesRoute = () => linearRead(ENVIRONMENT_ID, card.state);
  const directory = directoryOf(reader);
  serveDirectory(directory, (url, method) => {
    if (url.toString() === DIRECTORY_URL)
      return right.promise.then(() => jsonResponse(200, directory));
    if (url.pathname.endsWith("/members"))
      return jsonResponse(200, {
        viewer: { effectiveRole: reader === "viewer" ? "viewer" : "editor" },
      });
    if (url.pathname.endsWith("/hosts"))
      return jsonResponse(200, { hosts: [] });
    if (url.pathname !== LINK_PATH) return undefined;
    if (card.refuse !== null)
      return jsonResponse(card.refuse, { code: "server_error" });
    if (method === "DELETE") {
      card.state = LINEAR_ADMIN_NEEDED;
      return jsonResponse(200, { status: "ended" });
    }
    card.state = LINEAR_ASKED_MINE;
    return jsonResponse(200, { url: ADDRESS, expiresAt: LINEAR_LINK_LATER });
  });
  renderLive({
    environmentResolver: environmentAnswer(ENVIRONMENT_ID),
    connect: vi.fn(),
    dismiss: vi.fn(),
    catalogueId: "linear",
    canEdit: reader !== "teammate" && reader !== "reads the chat",
    canWrite: reader !== "reads the chat",
    canDismissConnect: reader !== "reads the chat",
    viewer: reader === "reads the chat",
  });
  return card;
}

function buttonNames(): string[] {
  return screen.queryAllByRole("button").map((button) => button.textContent);
}

async function cardShows(
  line: string,
  buttons: readonly string[],
): Promise<void> {
  expect(await screen.findByText(line)).toBeTruthy();
  await waitFor(() => expect(buttonNames()).toEqual(buttons));
}

async function readsSettle(): Promise<void> {
  await waitFor(() => expect(harness.queryClient?.isFetching()).toBe(0));
}

function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

/** The person leaves the window and comes back, which reads at once. */
function leaveAndReturn(): void {
  act(() => {
    focused = false;
    window.dispatchEvent(new Event("blur"));
  });
  act(() => {
    focused = true;
    window.dispatchEvent(new Event("focus"));
  });
}

describe("ConnectorProposalLive while a Linear admin has to approve", () => {
  it("copies a link for the admin, waits for them, and turns once they approved", async () => {
    const card = mountLinearCard("editor", LINEAR_ADMIN_NEEDED);
    await cardShows(NEEDS, ["Copy link for an admin", "Cancel"]);
    expect(
      screen.getByText(markedLine(`Connect Linear to ${TEAM_LABEL}`)),
    ).toBeTruthy();

    press("Copy link for an admin");

    await cardShows(WAITING, ["Copied", "Cancel"]);
    expect(clipboard.mock.calls).toEqual([[ADDRESS]]);
    expect(card.writes()).toEqual([
      {
        method: "POST",
        body: { actionSnapshot: { tools: null, install: INSTALL } },
      },
    ]);
    await readsSettle();

    card.state = LINEAR_CONNECTED;
    leaveAndReturn();

    await cardShows(CONNECTED, []);
  });

  it("ends the link from Cancel, and says so when it couldn't", async () => {
    const card = mountLinearCard("editor", LINEAR_ASKED_MINE);
    await cardShows(WAITING, ["Copy link", "Cancel"]);
    card.refuse = 500;

    press("Cancel");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't cancel",
    );
    await cardShows(WAITING, ["Copy link", "Cancel"]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    card.refuse = null;

    press("Cancel");

    await cardShows(NEEDS, ["Copy link for an admin", "Cancel"]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(card.writes().map(({ method }) => method)).toEqual([
      "DELETE",
      "DELETE",
    ]);
  });

  it.each([
    { state: LINEAR_ADMIN_NEEDED, line: NEEDS, name: "Copy link for an admin" },
    { state: LINEAR_NO_TEAMS, line: NO_TEAMS, name: "Open Linear" },
  ])(
    "offers nothing to press on Linear until the person's right is read: $name",
    async ({ state, line, name }) => {
      const card = mountUntoldCard("editor", state);
      await waitFor(() => expect(harness.servicesCalls).not.toHaveLength(0));
      await act(() => Promise.resolve());
      expect(screen.queryByText(line)).toBeNull();
      expect(buttonNames()).toEqual(["Not now", "Connect"]);
      expect(screen.getByRole("button", { name: "Connect" })).toHaveProperty(
        "disabled",
        true,
      );

      card.tellRight();

      expect(await screen.findByText(line)).toBeTruthy();
      expect(screen.getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      );
      expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    },
  );

  it("keeps each button's place once somebody else copied a link", async () => {
    const card = mountLinearCard("editor", LINEAR_ADMIN_NEEDED);
    await cardShows(NEEDS, ["Copy link for an admin", "Cancel"]);
    await readsSettle();
    const drawn = screen.getAllByRole("button");

    card.state = LINEAR_ASKED_THEIRS;
    leaveAndReturn();

    await cardShows(WAITING, ["Cancel"]);
    expect(screen.getAllByRole("button", { hidden: true })).toEqual(drawn);
  });

  it("says when the link couldn't be copied", async () => {
    const card = mountLinearCard("editor", LINEAR_ADMIN_NEEDED);
    await cardShows(NEEDS, ["Copy link for an admin", "Cancel"]);
    card.refuse = 500;

    press("Copy link for an admin");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't copy the link. Try again.",
    );
    expect(clipboard).not.toHaveBeenCalled();
  });

  it.each([
    {
      who: "a teammate of the person who copied the link",
      reader: "teammate",
      state: LINEAR_ASKED_THEIRS,
      line: WAITING,
      buttons: ["Cancel"],
    },
    {
      who: "the owner of a Personal, whose agents work already",
      reader: "personal",
      state: LINEAR_ADMIN_NEEDED,
      line: "Bots need a Linear admin · Acme",
      buttons: ["Copy link for an admin"],
    },
    {
      who: "a viewer",
      reader: "viewer",
      state: LINEAR_ASKED_MINE,
      line: WAITING,
      buttons: [],
    },
  ] as const)("offers $who what Settings does", async (row) => {
    mountLinearCard(row.reader, row.state);

    await cardShows(row.line, row.buttons);
  });
});

describe("ConnectorProposalLive while Linear's app has no team", () => {
  it("opens Linear's page of apps, and turns once a team was given", async () => {
    const card = mountLinearCard("editor", LINEAR_NO_TEAMS);
    await cardShows(NO_TEAMS, ["Open Linear"]);
    await readsSettle();

    press("Open Linear");

    expect(openLink.mock.calls).toEqual([
      ["https://linear.app/acme/settings/applications"],
    ]);

    card.state = LINEAR_CONNECTED;
    leaveAndReturn();

    await cardShows(CONNECTED, []);
  });

  it("shows a viewer only how it stands", async () => {
    mountLinearCard("viewer", LINEAR_NO_TEAMS);

    await cardShows(NO_TEAMS, []);
  });

  it("stays open in a bot's chat, where a connected one is closed", async () => {
    renderFocusedConnectorLive({
      canEdit: true,
      viewer: false,
      toolsStatus: "connected",
      catalogueId: "linear",
    });
    harness.servicesRoute = () => linearRead(PERSONAL_ID, LINEAR_NO_TEAMS);

    await cardShows(NO_TEAMS, ["Open Linear"]);
  });
});

it.each([
  { state: "waits for an admin", linear: LINEAR_ASKED_MINE, text: "Linear" },
  {
    state: "has no team",
    linear: LINEAR_NO_TEAMS,
    text: "LinearConnected",
  },
])(
  "names no workspace to a person who only reads the chat while Linear $state",
  async ({ linear, text }) => {
    mountLinearCard("reads the chat", linear);
    await waitFor(() => expect(harness.servicesCalls).not.toHaveLength(0));
    await readsSettle();

    expect(screen.getByTestId("connector-proposal").textContent).toBe(text);
  },
);
