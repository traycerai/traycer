import {
  RECEIPT,
  json,
  spinners,
} from "./environment-connectors-github-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { selectedPart } from "@/components/settings/environment/connector-selection";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  GITHUB_RETURN_PATHS,
  MCP_SERVERS_PATH,
} from "./environment-connectors-support";
import {
  ACCESS_DENIED,
  ACCESS_LINE,
  CUSTOM_NAME,
  FIRST_AT,
  MOVED_AT,
  LIST_CHANGED_LINE,
  SERVICES_READ,
  answerWith,
  holdNext,
  mountSettings,
  openSettings,
  prepareRoute,
  press,
  settled,
  slackRow,
} from "./environment-connectors-plain-row-support";
import {
  WIRE_PHASE_ID,
  wireEnvelope,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { connectorNamed, standingOf } from "./connector-list-test-support";

const SERVERS_READ = `GET ${MCP_SERVERS_PATH}`;
const SAVED_ATTEMPT_ID = "66666666-6666-4666-8666-666666666666";

/** Holds every request to `route` until the returned release. */
function holdAll(harness: TeamPageHarness, route: string): () => void {
  const served = harness.cloudResponses.get(route);
  if (served === undefined) throw new Error(`${route} is not served.`);
  const open = Promise.withResolvers<void>();
  harness.cloudResponses.set(route, async (request) => {
    await open.promise;
    return served(request);
  });
  return open.resolve;
}

describe("the reread before a changed connector's line", () => {
  const rows = [
    // The services list builds a service's row, the connector list a hand-added one's.
    { row: "Slack", provider: "slack", decides: SERVICES_READ },
    { row: CUSTOM_NAME, provider: "mcp", decides: SERVERS_READ },
  ];

  /** Presses Connect on `row`, whose prepare is refused once, with both list rereads held. */
  async function refuseOnce(row: string, provider: string) {
    const settings = await mountSettings({});
    const { harness, world } = settings;
    const page = openSettings(harness);
    await waitFor(() => connectorNamed(row));
    const prepare = holdNext(harness, prepareRoute(provider));
    await press(row, "Connect");
    await prepare.asked();
    const services = holdNext(harness, SERVICES_READ);
    const servers = holdNext(harness, SERVERS_READ);
    world.updatedAt = MOVED_AT;
    prepare.release(wireRefusal(409, "revision_conflict", null));
    await services.asked();
    await servers.asked();
    return { ...settings, page, services, servers };
  }

  /** The row waits: a spinner, no line, and nothing left to press but its own details. */
  function expectRereading(name: string): void {
    const item = connectorNamed(name);
    expect(spinners(item)).toHaveLength(1);
    expect(within(item).queryByRole("alert")).toBeNull();
    expect(
      within(item)
        .queryAllByRole("button")
        .filter((button) => !button.hasAttribute("aria-expanded")),
    ).toEqual([]);
  }

  it.each(rows)(
    "shows $row only a spinner until both lists landed, then the line, and one press starts from the new snapshot",
    async ({ row, provider, decides }) => {
      const { harness, wire, runtime, services, servers } = await refuseOnce(
        row,
        provider,
      );
      const [early, late] =
        decides === SERVICES_READ ? [servers, services] : [services, servers];
      expectRereading(row);
      act(() =>
        runtime.receive({
          attemptId: wire.prepares()[0].attemptId ?? "",
          receipt: RECEIPT,
        }),
      );

      early.release(null);
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
      expectRereading(row);

      late.release(null);
      await waitFor(() =>
        expect(standingOf(connectorNamed(row))).toMatch(LIST_CHANGED_LINE),
      );
      expect(spinners(connectorNamed(row))).toEqual([]);
      expect(wire.attemptCalls()).toEqual([]);

      await press(row, "Try again");
      await waitFor(() => expect(runtime.opened).toHaveLength(1));
      expect(wire.prepares().map((call) => call.body.selection)).toMatchObject([
        { actionSnapshot: { tools: { updatedAt: FIRST_AT } } },
        { actionSnapshot: { tools: { updatedAt: MOVED_AT } } },
      ]);
      expect(standingOf(connectorNamed(row))).not.toMatch(LIST_CHANGED_LINE);
    },
  );

  it.each(rows)(
    "keeps $row waiting when Discord's Connect replaces the connector list read, until the newer read answers",
    async ({ row, provider }) => {
      const { harness, wire, runtime, services, servers } = await refuseOnce(
        row,
        provider,
      );
      services.release(null);
      const newer = holdNext(harness, SERVERS_READ);
      await press("Discord", "Connect");
      await newer.asked();
      servers.release(null);
      await screen.findByText("Finish connecting in your browser");
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
      expectRereading(row);

      newer.release(null);
      await waitFor(() =>
        expect(standingOf(connectorNamed(row))).toMatch(LIST_CHANGED_LINE),
      );
      await press(row, "Try again");
      await waitFor(() => expect(runtime.opened).toHaveLength(2));
      expect(
        wire
          .prepares()
          .filter((call) => call.provider === provider)
          .at(-1)?.body.selection,
      ).toMatchObject({ actionSnapshot: { tools: { updatedAt: MOVED_AT } } });
    },
  );

  it.each(rows)(
    "shows $row's line after its list failed to reread",
    async ({ row, provider, decides }) => {
      const { harness, services, servers } = await refuseOnce(row, provider);
      const failed = json(500, {});
      answerWith(harness, decides, failed);
      services.release(decides === SERVICES_READ ? failed : null);
      servers.release(decides === SERVERS_READ ? failed : null);

      expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();
      await settled(harness);
      // With its list unread, the refusal is the page's own line.
      expect(screen.getAllByText(LIST_CHANGED_LINE)).toHaveLength(1);
      expect(spinners(document.body)).toEqual([]);
    },
  );

  it("keeps the hand-added row's refusal when services answer first and the server list then fails", async () => {
    const { harness, services, servers } = await refuseOnce(CUSTOM_NAME, "mcp");
    const failed = json(500, {});
    answerWith(harness, SERVERS_READ, failed);

    // Services settles while the server list read is still in flight; the gate
    // must not clear the refusal before the server list finishes.
    services.release(null);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));

    servers.release(failed);
    expect(await screen.findByText(LIST_CHANGED_LINE)).toBeTruthy();
    await settled(harness);
    expect(screen.getAllByText(LIST_CHANGED_LINE)).toHaveLength(1);
    expect(spinners(document.body)).toEqual([]);
  });

  it.each(rows)(
    "lets $row start again after the page closed during the reread",
    async ({ row, provider }) => {
      const { harness, runtime, page, services, servers } = await refuseOnce(
        row,
        provider,
      );
      page.close();
      services.release(null);
      servers.release(null);
      await settled(harness);

      page.reopen();

      await waitFor(() =>
        expect(standingOf(connectorNamed(row))).toMatch(LIST_CHANGED_LINE),
      );
      await press(row, "Try again");
      await waitFor(() => expect(runtime.opened).toHaveLength(1));
    },
  );

  it.each(rows)(
    "shows only the page's own message for $row when both lists are denied",
    async ({ row, provider }) => {
      const { harness, services, servers } = await refuseOnce(row, provider);
      answerWith(harness, SERVICES_READ, ACCESS_DENIED);
      answerWith(harness, SERVERS_READ, ACCESS_DENIED);
      services.release(ACCESS_DENIED);
      servers.release(ACCESS_DENIED);
      await settled(harness);

      expect(await screen.findByText(ACCESS_LINE)).toBeTruthy();
      expect(screen.queryByText(LIST_CHANGED_LINE)).toBeNull();
      expect(screen.queryByText(row)).toBeNull();
    },
  );

  it("blocks nobody while a restored attempt rereads", async () => {
    const { world, harness, wire, runtime } = await mountSettings({
      attempt: (call, operation) =>
        call.attemptId === SAVED_ATTEMPT_ID && operation === "status"
          ? wireEnvelope(
              call,
              { kind: "refused", code: "revision_conflict", reason: null },
              WIRE_PHASE_ID,
            )
          : null,
    });
    wire.serve(SAVED_ATTEMPT_ID, "slack");
    await runtime.persist({
      environmentId: "env-a",
      provider: "slack",
      attemptId: SAVED_ATTEMPT_ID,
      verifier: "A".repeat(43),
      selection: selectedPart(slackRow(world), false),
      phaseId: WIRE_PHASE_ID,
      expiresAtMs: Date.now() + 600_000,
      copies: 0,
    });
    openSettings(harness);
    await waitFor(() => connectorNamed("Slack"));
    const status = holdNext(
      harness,
      `POST ${GITHUB_RETURN_PATHS.status(SAVED_ATTEMPT_ID)}`,
    );
    // The app restores its saved attempts each time the sign-in is confirmed.
    act(() => useAuthStore.setState({ status: "unverified" }));
    act(() => useAuthStore.setState({ status: "signed-in" }));
    await status.asked();
    await waitFor(() => connectorNamed("Slack"));
    const releaseServers = holdAll(harness, SERVERS_READ);
    status.release(null);
    await waitFor(() => expectRereading("Slack"));

    await press("Discord", "Connect");
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    const { attemptId } = wire.starts()[0];
    await screen.findByText("Finish connecting in your browser");
    act(() =>
      runtime.receive({ attemptId: attemptId ?? "", receipt: RECEIPT }),
    );
    await waitFor(() =>
      expect(wire.attemptCalls().map((call) => call.operation)).toContain(
        "redeem",
      ),
    );

    releaseServers();
    expect(
      await within(connectorNamed("Slack")).findByText(LIST_CHANGED_LINE),
    ).toBeTruthy();
  });
});
