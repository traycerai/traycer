import {
  ADDED_AT,
  BASE_PATH,
  CREATE_KEY,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  SECRET_NEW_ID,
  SECRET_REMOVED_ID,
  TYPED_SECRET,
  VALUE_SAVED_AT,
  VERSION_1_ID,
  VERSION_2_ID,
  type HarnessState,
  type MountedPage,
  environmentRow,
  makeSecret,
  mountSecretsPage,
  openGate,
  rowOf,
  saveNewKey,
  servingComputer,
  settled,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  EnvironmentSecretRemovalV12,
  EnvironmentSecretsListResponseV12,
} from "@traycer/protocol/host/environment-schemas";
import {
  authnAnswer,
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { openRowMenuAction } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  REMOVED_SECRETS_CLEANUP,
  REMOVED_SECRETS_NEEDS_RETRY,
  formatSecretUpdatedDate,
  removedSecretCopiesLine,
} from "@/lib/sandboxes/secrets-page-copy";

const LIST_READ =
  "GET ?include=cleanup_failure,version_dates&omit=holders,removal_targets";
const ACCESS_READ = "GET ?include=access&omit=holders,removed";
const DESTROY = `POST /${SECRET_1_ID}/versions/${VERSION_1_ID}/destroy`;
const REQUEST_LIMIT_MS = 15_000;

const SERVERS = [
  { server: "a server that trims the list", trimsList: true },
  { server: "an older server", trimsList: false },
];

/** Every request the page sent for secrets, as method, path under them, query. */
function secretRequests(harness: TeamPageHarness): string[] {
  return harness.cloudRequests.flatMap((request) => {
    const url = new URL(request.url);
    return url.pathname.startsWith(BASE_PATH)
      ? [
          `${request.method} ${url.pathname.slice(BASE_PATH.length)}${url.search}`,
        ]
      : [];
  });
}

/**
 * Past `before`, the page sent its write, read the list once and read access,
 * and nothing else. Access is read once more where the new list overtook it.
 */
function expectAsked(
  harness: TeamPageHarness,
  before: number,
  write: string,
): void {
  const sent = secretRequests(harness).slice(before);
  expect(sent.filter((request) => request !== ACCESS_READ).sort()).toEqual(
    [LIST_READ, write].sort(),
  );
  expect(sent).toContain(ACCESS_READ);
}

function fixedKey(secretId: string, name: string) {
  return makeSecret({
    secretId,
    name,
    accessMode: "fixed",
    accessRevision: 0,
    destinations: ["api.stripe.com"],
  });
}

function host(
  name: string,
  state: "requested" | "confirmed",
  failed: boolean,
): EnvironmentSecretRemovalV12["targets"][number] {
  return {
    target: "host",
    hostId: `id-${name}`,
    hostName: name,
    state,
    at: ADDED_AT,
    failedAt: failed ? ADDED_AT : null,
  };
}

const BROKER_SLOT: EnvironmentSecretRemovalV12["targets"][number] = {
  target: "broker_current",
  hostId: null,
  hostName: null,
  state: "requested",
  at: ADDED_AT,
  failedAt: null,
};

function removedKey(
  id: string,
  name: string,
  targets: EnvironmentSecretRemovalV12["targets"],
): EnvironmentSecretsListResponseV12["removed"][number] {
  return {
    id,
    name,
    removal: {
      outcome: "cleanup_requested",
      revokedAt: ADDED_AT,
      destroyedAt: null,
      targets,
    },
  };
}

function removedRow(name: string): HTMLElement {
  const row = screen
    .getAllByTestId("removed-secret-row")
    .find((entry) => entry.getAttribute("data-secret-name") === name);
  if (row === undefined) throw new Error(`No removed row for ${name}`);
  return row;
}

async function openRemovedGroup(user: UserEvent): Promise<void> {
  await user.click(await screen.findByTestId("secrets-removed-toggle"));
}

async function toggleRemovedRow(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  const row = removedRow(name);
  await user.click(within(row).getByTestId("removed-secret-row-name"));
  return row;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** From here on, the app's timers move only as the test advances them. */
function holdClock(): void {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
}

describe("what the Secrets page asks authn", () => {
  it("opens with one list, one capabilities and one access read, and no read per row", async () => {
    // The list is in before the access read starts: one the list overtakes is
    // read once more.
    const capabilities = openGate();
    const { harness } = mountSecretsPage({
      setup: (held) => {
        held.capabilitiesGate = capabilities.promise;
      },
      source: personalPoolSource(),
      secrets: [
        makeSecret({ name: "API_KEY" }),
        makeSecret({ secretId: SECRET_2_ID, name: "OTHER_KEY" }),
        fixedKey(SECRET_NEW_ID, "STRIPE_KEY"),
        fixedKey(SECRET_EXTRA_ID, "HOOK_KEY"),
      ],
      removed: [
        removedKey(SECRET_REMOVED_ID, "OLD_KEY", [
          host("dev-box", "requested", false),
        ]),
      ],
    });
    await waitFor(() => {
      expect(secretRequests(harness)).toContain(LIST_READ);
      expect(
        harness.queryClient.isFetching({
          predicate: (query) =>
            JSON.stringify(query.queryKey).includes("environment.secrets.list"),
        }),
      ).toBe(0);
    });
    capabilities.resolve();
    await environmentRow("API_KEY");
    await environmentRow("OTHER_KEY");
    await screen.findByTestId("secrets-removed-disclosure");
    await settled(harness);

    expect(secretRequests(harness).sort()).toEqual(
      [ACCESS_READ, LIST_READ, "GET /capabilities?include=enabled"].sort(),
    );
    // A fixed key names the servers using it: one read for the whole page.
    expect(
      harness.paramsOf("environment.configuration.mcpServers.list"),
    ).toHaveLength(1);
  });

  it("asks only the list and the access read again after an Add, without waiting for the hand-over", async () => {
    const user = userEvent.setup();
    servingComputer.serves = true;
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY" })],
    });
    await environmentRow("API_KEY");
    await user.click(await screen.findByTestId("secrets-add"));
    await settled(harness);
    const before = secretRequests(harness).length;
    const handOver = openGate();
    state.readNowGate = handOver.promise;

    await saveNewKey(
      user,
      screen.getByTestId("secrets-inline-add"),
      "FRESH_KEY",
    );

    await environmentRow("FRESH_KEY");
    expect(state.readNowReceived).toBe(1);
    handOver.resolve();
    await settled(harness);
    expectAsked(harness, before, "POST /values");
  });

  it("asks only the list and the access read again after a Remove, without waiting for the hand-over", async () => {
    const user = userEvent.setup();
    servingComputer.serves = true;
    const { harness, state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY" })],
    });
    await openRowMenuAction(
      user,
      await environmentRow("API_KEY"),
      "secret-row-remove",
    );
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await settled(harness);
    const before = secretRequests(harness).length;
    const handOver = openGate();
    state.readNowGate = handOver.promise;

    await user.click(confirm);

    await waitFor(() => {
      expect(screen.queryByTestId("secret-environment-row")).toBeNull();
    });
    expect(state.readNowReceived).toBe(1);
    handOver.resolve();
    await settled(harness);
    expectAsked(harness, before, DESTROY);
  });

  it("reads one removed key's versions while its row is open, and no other's", async () => {
    const user = userEvent.setup();
    const versionsOf = (id: string): string => `GET /${id}/versions`;
    const targets = [host("dev-box", "requested", false)];
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      removed: [
        removedKey(SECRET_2_ID, "OLD_KEY", targets),
        removedKey(SECRET_REMOVED_ID, "OLDER_KEY", targets),
      ],
    });
    await screen.findByTestId("secrets-removed-disclosure");
    await settled(harness);
    const atRest = secretRequests(harness);

    await openRemovedGroup(user);
    await settled(harness);
    expect(secretRequests(harness)).toEqual(atRest);

    holdClock();
    const row = removedRow("OLD_KEY");
    fireEvent.click(within(row).getByTestId("removed-secret-row-name"));
    await advance(0);
    const reads = (): string[] =>
      secretRequests(harness).filter((request) =>
        request.endsWith("/versions"),
      );
    expect(reads()).toEqual([versionsOf(SECRET_2_ID)]);
    await advance(5_000);
    expect(reads()).toEqual([versionsOf(SECRET_2_ID), versionsOf(SECRET_2_ID)]);

    fireEvent.click(within(row).getByTestId("removed-secret-row-name"));
    await advance(30_000);
    expect(reads()).toHaveLength(2);
  });
});

describe.each(SERVERS)("removed keys from $server", ({ trimsList }) => {
  const askingServer = (held: HarnessState): void => {
    held.trimsList = trimsList;
  };

  it("counts the hosts still holding a copy and names the failed ones, from the list alone", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      setup: askingServer,
      removed: [
        removedKey(SECRET_1_ID, "WAITING_KEY", [
          host("dev-box", "requested", false),
          host("laptop", "requested", false),
          host("ci-box", "confirmed", false),
          BROKER_SLOT,
        ]),
        removedKey(SECRET_2_ID, "ONE_FAILED_KEY", [
          host("dev-box", "requested", true),
          host("laptop", "requested", false),
        ]),
        removedKey(SECRET_REMOVED_ID, "TWO_FAILED_KEY", [
          host("dev-box", "requested", true),
          host("laptop", "requested", true),
        ]),
      ],
    });
    const disclosure = await screen.findByTestId("secrets-removed-disclosure");
    expect(disclosure.textContent).toContain(REMOVED_SECRETS_NEEDS_RETRY);
    await openRemovedGroup(user);

    const statusOf = (name: string): string | null =>
      within(removedRow(name)).getByTestId("secret-removal-status").textContent;
    expect(statusOf("WAITING_KEY")).toBe(removedSecretCopiesLine(2));
    expect(statusOf("ONE_FAILED_KEY")).toBe("dev-box couldn't delete its copy");
    expect(statusOf("TWO_FAILED_KEY")).toBe(
      "2 hosts couldn't delete their copies",
    );
    expect(secretRequests(harness)).not.toContain(
      `GET /${SECRET_1_ID}/versions`,
    );
  });

  it("says cleanup is in progress in the group line where no host failed", async () => {
    mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      setup: askingServer,
      removed: [
        removedKey(SECRET_1_ID, "WAITING_KEY", [
          host("dev-box", "requested", false),
          host("laptop", "requested", false),
        ]),
      ],
    });

    expect(
      (await screen.findByTestId("secrets-removed-status")).textContent,
    ).toBe(REMOVED_SECRETS_CLEANUP);
  });

  it("names every sandbox still holding a copy in an opened row", async () => {
    const user = userEvent.setup();
    const entry = removedKey(SECRET_1_ID, "WAITING_KEY", [
      host("dev-box", "requested", false),
      host("laptop", "requested", false),
    ]);
    const versions = openGate();
    mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      removed: [entry],
      setup: (held) => {
        askingServer(held);
        held.versionsRemoval = entry.removal;
        held.versionsGate = versions.promise;
      },
    });
    await openRemovedGroup(user);

    const row = await toggleRemovedRow(user, "WAITING_KEY");

    const opened = within(row).getByTestId("removed-secret-row-opened");
    // A trimmed list counts two hosts and names neither.
    expect(
      within(opened).queryByTestId("removed-secret-names-loading") !== null,
    ).toBe(trimsList);
    versions.resolve();
    await waitFor(() => {
      expect(opened.textContent).toContain("dev-box · laptop");
    });
    expect(
      within(opened).queryByTestId("removed-secret-names-loading"),
    ).toBeNull();
  });

  it("dates a fixed key's value", async () => {
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [fixedKey(SECRET_1_ID, "STRIPE_KEY")],
      setup: askingServer,
    });
    await settled(harness);

    await waitFor(() => {
      expect(rowOf("STRIPE_KEY").textContent).toContain(
        formatSecretUpdatedDate(trimsList ? VALUE_SAVED_AT : ADDED_AT),
      );
    });
  });
});

describe("an opened removed key a trimmed list names no host for", () => {
  it("says the details couldn't load when its versions read fails", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      removed: [
        removedKey(SECRET_1_ID, "WAITING_KEY", [
          host("dev-box", "requested", false),
          host("laptop", "requested", false),
        ]),
      ],
      setup: (held) => {
        held.trimsList = true;
      },
    });
    harness.cloudResponses.set(`GET ${BASE_PATH}/${SECRET_1_ID}/versions`, () =>
      authnAnswer(500, { code: "unavailable", error: "Unavailable" }),
    );
    await openRemovedGroup(user);

    const row = await toggleRemovedRow(user, "WAITING_KEY");

    await waitFor(() => {
      expect(
        within(row).getByTestId("removed-secret-row-opened").textContent,
      ).toContain("Couldn't load details.");
    });
  });
});

/** authn applies `change` and its answer never arrives. */
function loseAnswer(
  harness: TeamPageHarness,
  key: string,
  change: () => void,
): void {
  harness.cloudResponses.set(key, () => {
    change();
    return new Promise<never>(() => undefined);
  });
}

describe("a Remove whose answer is lost", () => {
  const REMOVE_UNCONFIRMED =
    "Couldn't confirm STRIPE_KEY was removed. Try again.";

  async function loseRemove(
    change: (state: HarnessState) => void,
  ): Promise<MountedPage> {
    const user = userEvent.setup();
    const mounted = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "STRIPE_KEY" })],
    });
    const { harness, state } = mounted;
    await openRowMenuAction(
      user,
      await environmentRow("STRIPE_KEY"),
      "secret-row-remove",
    );
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await settled(harness);
    loseAnswer(harness, DESTROY.replace("POST ", `POST ${BASE_PATH}`), () => {
      change(state);
    });

    holdClock();
    fireEvent.click(confirm);
    await advance(REQUEST_LIMIT_MS);
    await advance(0);
    return mounted;
  }

  const destroys = (harness: TeamPageHarness): string[] =>
    secretRequests(harness).filter((request) => request === DESTROY);

  it.each([
    {
      list: "no longer names the key",
      change: (state: HarnessState) => {
        state.secrets = [];
      },
      removedGroup: false,
    },
    {
      list: "has the key among the removed ones",
      change: (state: HarnessState) => {
        state.secrets = [];
        state.removed = [
          removedKey(SECRET_1_ID, "STRIPE_KEY", [
            host("dev-box", "requested", false),
          ]),
        ];
      },
      removedGroup: true,
    },
  ])(
    "closes the panel when the list $list",
    async ({ change, removedGroup }) => {
      const { harness } = await loseRemove(change);

      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
      expect(screen.queryByTestId("secret-environment-row")).toBeNull();
      expect(screen.queryByTestId("secrets-removed-disclosure") !== null).toBe(
        removedGroup,
      );
      expect(destroys(harness)).toHaveLength(1);
    },
  );

  it.each([
    { list: "still names the key", change: () => undefined },
    {
      list: "can't be read",
      change: (state: HarnessState) => {
        state.plainListFailing = true;
      },
    },
  ])(
    "keeps the panel, saying it couldn't confirm, when the list $list",
    async ({ change }) => {
      const { harness } = await loseRemove(change);

      expect(screen.getByTestId("secret-remove-error").textContent).toBe(
        REMOVE_UNCONFIRMED,
      );
      expect(screen.getByTestId("secret-inline-delete-panel")).toBeTruthy();
      expect(destroys(harness)).toHaveLength(1);
    },
  );
});

describe("an Add whose answer is lost", () => {
  async function loseAdd(
    listedBefore: HarnessState["secrets"],
    change: (state: HarnessState) => void,
  ): Promise<MountedPage> {
    const user = userEvent.setup();
    const mounted = mountSecretsPage({
      source: personalPoolSource(),
      secrets: listedBefore,
    });
    const { harness, state } = mounted;
    await settled(harness);
    if (listedBefore.length > 0) {
      await user.click(await screen.findByTestId("secrets-add"));
    }
    const editor = await screen.findByTestId("secrets-inline-add");
    await user.type(
      within(editor).getByTestId("secret-editor-name"),
      "FRESH_KEY",
    );
    await user.type(
      within(editor).getByTestId("secret-editor-value"),
      TYPED_SECRET,
    );
    await settled(harness);
    loseAnswer(harness, CREATE_KEY, () => {
      change(state);
    });

    holdClock();
    fireEvent.click(within(editor).getByTestId("secret-editor-submit"));
    await advance(REQUEST_LIMIT_MS);
    await advance(0);
    return mounted;
  }

  const creates = (harness: TeamPageHarness): string[] =>
    secretRequests(harness).filter((request) => request === "POST /values");

  const saved = makeSecret({
    secretId: SECRET_NEW_ID,
    name: "FRESH_KEY",
    versionId: VERSION_2_ID,
  });

  it("closes as saved and draws the row when the list names the key", async () => {
    const { harness } = await loseAdd([], (state) => {
      state.secrets = [saved];
    });

    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(rowOf("FRESH_KEY")).toBeTruthy();
    expect(creates(harness)).toHaveLength(1);
  });

  it.each([
    { list: "doesn't name the key", listedBefore: [] },
    { list: "named the key before the press", listedBefore: [saved] },
  ])(
    "keeps the form, saying it couldn't confirm, when the list $list",
    async ({ listedBefore }) => {
      const { harness } = await loseAdd(listedBefore, () => undefined);

      const editor = screen.getByTestId("secrets-inline-add");
      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain("Couldn't confirm FRESH_KEY was saved. Try again.");
      expect(creates(harness)).toHaveLength(1);
    },
  );
});
