import {
  ADDED_AT,
  DESTROY,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_EXTRA_ID,
  SECRET_NEW_ID,
  SECRET_REMOVED_ID,
  VALUE_SAVED_AT,
  environmentRow,
  host,
  makeSecret,
  mountSecretsPage,
  openGate,
  removedKey,
  rowOf,
  saveNewKey,
  secretRequests,
  servingComputer,
  settled,
} from "./secrets-page-environment-test-support";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import {
  personalPoolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { openRowMenuAction } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { formatSecretUpdatedDate } from "@/lib/sandboxes/secrets-page-copy";

const LIST_READ =
  "GET ?include=access,cleanup_failure,computers,version_dates&omit=holders,removal_targets";

/** Past `before`, the page sent its write and read the list once: no more. */
function expectAsked(
  harness: TeamPageHarness,
  before: number,
  write: string,
): void {
  const sent = secretRequests(harness).slice(before);
  expect(sent.sort()).toEqual([LIST_READ, write].sort());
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

describe("what the Secrets page asks authn", () => {
  it("opens with one list and one capabilities read, no access read and no read per row", async () => {
    const { harness } = mountSecretsPage({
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
    await environmentRow("API_KEY");
    await environmentRow("OTHER_KEY");
    await settled(harness);

    expect(secretRequests(harness).sort()).toEqual(
      [
        LIST_READ,
        "GET /capabilities?include=enabled,bulk_remove,computers",
      ].sort(),
    );
    // A fixed key names the servers using it: one read for the whole page.
    expect(
      harness.paramsOf("environment.configuration.mcpServers.list"),
    ).toHaveLength(1);
  });

  it("asks only the list again after an Add, without waiting for the hand-over", async () => {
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

  it("asks only the list again after a Remove, without waiting for the hand-over", async () => {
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
});

it.each([
  { server: "a server that dates values", datesValues: true },
  { server: "an older server", datesValues: false },
])("dates a fixed key's value on $server", async ({ datesValues }) => {
  mountSecretsPage({
    source: personalPoolSource(),
    secrets: [fixedKey(SECRET_1_ID, "STRIPE_KEY")],
    setup: (held) => {
      held.datesValues = datesValues;
    },
  });

  await waitFor(() => {
    expect(rowOf("STRIPE_KEY").textContent).toContain(
      formatSecretUpdatedDate(datesValues ? VALUE_SAVED_AT : ADDED_AT),
    );
  });
});
