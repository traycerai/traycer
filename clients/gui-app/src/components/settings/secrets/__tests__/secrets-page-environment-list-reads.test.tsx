import {
  ADDED_AT,
  BASE_PATH,
  DESTROY,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  SECRET_NEW_ID,
  SECRET_REMOVED_ID,
  VALUE_SAVED_AT,
  type HarnessState,
  advance,
  drawn,
  environmentRow,
  holdClock,
  host,
  makeSecret,
  mountSecretsPage,
  openGate,
  openRemovedGroup,
  pollList,
  removedKey,
  removedRow,
  rowOf,
  saveNewKey,
  secretRequests,
  servingComputer,
  settled,
  toggleRemovedRow,
} from "./secrets-page-environment-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { EnvironmentSecretRemovalV12 } from "@traycer/protocol/host/environment-schemas";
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
const SERVERS = [
  { server: "a server that trims the list", trimsList: true },
  { server: "an older server", trimsList: false },
];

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

const BROKER_SLOT: EnvironmentSecretRemovalV12["targets"][number] = {
  target: "broker_current",
  hostId: null,
  hostName: null,
  state: "requested",
  at: ADDED_AT,
  failedAt: null,
};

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
      [
        ACCESS_READ,
        LIST_READ,
        "GET /capabilities?include=enabled,bulk_remove",
      ].sort(),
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

  it.each([
    { read: "answers", fails: false },
    { read: "fails", fails: true },
  ])(
    "doesn't draw a reopened row from its old versions answer, before or after the new read $read",
    async ({ fails }) => {
      const user = userEvent.setup();
      const names = ["a-box", "b-box", "c-box"];
      const waitingOn = (count: number) =>
        removedKey(
          SECRET_1_ID,
          "WAITING_KEY",
          names.map((name, index) =>
            host(name, index < count ? "requested" : "confirmed", false),
          ),
        );
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [waitingOn(3)],
        setup: (held) => {
          askingServer(held);
          held.versionsRemoval = waitingOn(3).removal;
        },
      });
      await openRemovedGroup(user);
      const row = await toggleRemovedRow(user, "WAITING_KEY");
      const opened = (): HTMLElement =>
        within(row).getByTestId("removed-secret-row-opened");
      const line = (): string | null =>
        within(row).getByTestId("secret-removal-status").textContent;
      await waitFor(() => {
        expect(opened().textContent).toContain("a-box · b-box · c-box");
      });
      await toggleRemovedRow(user, "WAITING_KEY");
      state.removed = [waitingOn(2)];
      await act(() => pollList(harness));
      await waitFor(() => {
        expect(line()).toBe(removedSecretCopiesLine(2));
      });

      const versions = openGate();
      state.versionsGate = versions.promise;
      if (fails) {
        harness.cloudResponses.set(
          `GET ${BASE_PATH}/${SECRET_1_ID}/versions`,
          async () => {
            await versions.promise;
            return authnAnswer(500, {
              code: "unavailable",
              error: "Unavailable",
            });
          },
        );
      }
      await toggleRemovedRow(user, "WAITING_KEY");

      expect(line()).toBe(removedSecretCopiesLine(2));
      expect(opened().textContent).not.toContain("c-box");

      state.versionsRemoval = waitingOn(1).removal;
      versions.resolve();
      await settled(harness);
      await drawn();
      expect(line()).toBe(removedSecretCopiesLine(fails ? 2 : 1));
      expect(opened().textContent).not.toContain("c-box");
      expect(opened().textContent.includes("b-box")).toBe(fails && !trimsList);
    },
  );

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

  it("waits for a reopened row's new read instead of saying its last one failed", async () => {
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
    const key = `GET ${BASE_PATH}/${SECRET_1_ID}/versions`;
    harness.cloudResponses.set(key, () =>
      authnAnswer(500, { code: "unavailable", error: "Unavailable" }),
    );
    await openRemovedGroup(user);
    const row = await toggleRemovedRow(user, "WAITING_KEY");
    const opened = (): HTMLElement =>
      within(row).getByTestId("removed-secret-row-opened");
    await waitFor(() => {
      expect(opened().textContent).toContain("Couldn't load details.");
    });
    await toggleRemovedRow(user, "WAITING_KEY");

    harness.cloudResponses.set(key, () => new Promise<never>(() => undefined));
    await toggleRemovedRow(user, "WAITING_KEY");

    expect(
      within(opened()).getByTestId("removed-secret-names-loading"),
    ).toBeTruthy();
    expect(opened().textContent).not.toContain("Couldn't load details.");
  });
});
