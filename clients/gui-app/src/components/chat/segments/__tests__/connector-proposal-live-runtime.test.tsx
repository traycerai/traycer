import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  installLiveHarness,
  proposalDirectory,
  harness,
  expectNoUrlOrReason,
  mountedServicesQuery,
  scopeKey,
  githubServices,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import {
  RECEIPT,
  OTHER_ATTEMPT_ID,
  UNMATCHED_NOTICE,
  LAUNCH_URL,
  SLACK_CONNECTED,
  newReturnsWire,
  wireCalls,
  returnSteps,
  firstCall,
  startedAttemptId,
  rowOf,
  serveUnconnected,
  holdStage,
  slackServices,
  expectNoVendorPage,
  type MountedCard,
  type ReturnsWire,
  mountCard,
  mountCards,
  holdNextServices,
  pressOnCard,
  proposalCard,
  refusalResponse,
  renderedRow,
  settled,
  pressConnect,
  pressUntilWaiting,
  deliverReturn,
} from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECT_FAILED,
  connectRefusalLine,
} from "@/components/settings/environment/connector-refusal";
import { WIRE_LAUNCH_NONCE } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_RETURN_PATHS,
  withHeldConnectorNotifications,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { toast } from "sonner";
import { jsonResponse } from "@/hooks/environment/__tests__/own-environment-authn-test-support";

installLiveHarness();

const CHANGED_LINE = connectRefusalLine("revision_conflict");
const UNAVAILABLE_LINE = connectRefusalLine("broker_unavailable");
const EXPIRED_LINE = connectRefusalLine("connector_state_expired");
const SLACK_AUTHORIZE = {
  kind: "authorize",
  url: "https://slack.com/oauth/v2/authorize?client_id=1",
  launchNonce: WIRE_LAUNCH_NONCE,
} as const;

describe("ConnectorProposalLive through the mounted connector runtime", () => {
  it("presses Slack through prepare and start, opens only the launcher, and refreshes bot reads once on the delivered return", async () => {
    let connected = false;
    harness.servicesRoute = () => jsonResponse(200, slackServices(connected));
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });

    await pressUntilWaiting(card, "Slack");

    expect(returnSteps(wire)).toEqual([
      "GET capabilities",
      "POST slack/prepare",
      "POST slack/start",
    ]);
    expect(firstCall(wire, "prepare").body).toMatchObject({
      purpose: "install",
      selection: { catalogueId: "slack", part: "events", serverId: null },
    });
    expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
    expect(
      harness.transport?.requests.filter((request) =>
        request.url.pathname.includes("/connector-installs/"),
      ),
    ).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
    expectNoUrlOrReason();

    connected = true;
    deliverReturn(card, wire);

    await waitFor(() => expect(card.botRefreshes()).toBe(1));
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();
    expect(wireCalls(wire, "redeem")).toHaveLength(1);
    expect(firstCall(wire, "redeem").body).toMatchObject({
      proof: { kind: "receipt", receipt: RECEIPT },
    });
    expect(card.botRefreshes()).toBe(1);
    expectNoUrlOrReason();
  });

  it("redeems nothing for a return of another attempt and once for the matching one", async () => {
    let connected = false;
    harness.servicesRoute = () => jsonResponse(200, slackServices(connected));
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const notice = vi.spyOn(toast, "info").mockReturnValue("notice");
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "Slack");

    act(() => {
      card.runner.deliver({ attemptId: OTHER_ATTEMPT_ID, receipt: RECEIPT });
    });
    await waitFor(() => expect(notice).toHaveBeenCalledWith(UNMATCHED_NOTICE));
    expect(wireCalls(wire, "redeem")).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
    expect(screen.getByText("Finish connecting in your browser")).toBeTruthy();

    connected = true;
    deliverReturn(card, wire);
    await waitFor(() => expect(card.botRefreshes()).toBe(1));

    // The attempt is settled: the same return finds no owner and redeems nothing more.
    deliverReturn(card, wire);
    await waitFor(() => expect(notice).toHaveBeenCalledTimes(2));
    expect(wireCalls(wire, "redeem")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(1);
    notice.mockRestore();
  });

  it("finishes an attempt already waiting while its dismissed card stays closed", async () => {
    let connected = false;
    harness.servicesRoute = () => jsonResponse(200, slackServices(connected));
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "Slack");

    card.live.dismissPrimary();
    connected = true;
    deliverReturn(card, wire);

    // The started attempt is the operation's, not the card's: it commits and
    // refreshes the app's reads without reopening the request.
    await waitFor(() => expect(wireCalls(wire, "redeem")).toHaveLength(1));
    await waitFor(() => expect(card.botRefreshes()).toBe(1));
    expect(screen.getByText("Dismissed")).toBeTruthy();
    expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it.each([
    ["discord", "Discord"],
    ["teams", "Teams"],
  ])(
    "starts the service-only %s proposal through the broker",
    async (catalogueId, name) => {
      harness.servicesRoute = () =>
        jsonResponse(200, {
          connectors: [
            {
              catalogueId,
              tools: null,
              events: { status: "disconnected", installs: [] },
              actionSnapshot: EMPTY_ACTION_SNAPSHOT,
            },
          ],
        });
      const wire = newReturnsWire([catalogueId]);
      const card = await mountCard({
        wire,
        catalogueId,
        directory: proposalDirectory,
      });

      await pressUntilWaiting(card, name);

      expect(returnSteps(wire)).toEqual([
        "GET capabilities",
        `POST ${catalogueId}/prepare`,
        `POST ${catalogueId}/start`,
      ]);
      expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
      expect(
        harness.transport?.requests.filter((request) =>
          request.url.pathname.includes("/connector-installs/"),
        ),
      ).toEqual([]);
    },
  );
});

describe("a card beside another service's card", () => {
  describe.each([
    { catalogueId: "discord", name: "Discord" },
    { catalogueId: "github", name: "GitHub" },
  ])("$name", ({ catalogueId, name }) => {
    it.each(["before its press, not yet rendered", "during its start"])(
      "starts once from the row on screen after Slack's Cancel when the reread lands %s",
      async (moment) => {
        let slack = rowOf("slack");
        harness.servicesRoute = () =>
          jsonResponse(200, {
            connectors: [slack, rowOf(catalogueId)],
          });
        const wire = newReturnsWire(["slack", catalogueId]);
        const card = await mountCards({
          wire,
          catalogueId: "slack",
          peer: catalogueId,
          directory: proposalDirectory,
        });
        await pressOnCard("Slack", "Connect");
        await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
        // The start refreshes the list too, so the read held next is the Cancel's.
        await settled(card);
        const onScreen = renderedRow(catalogueId);
        const reread = holdNextServices();
        await pressOnCard("Slack", "Cancel");
        await reread.asked();
        slack = slackServices(true).connectors[0];
        const land = async () => {
          const { state } = mountedServicesQuery(card.live.queryClient);
          const before = state.dataUpdateCount;
          reread.release();
          await waitFor(() =>
            expect(
              mountedServicesQuery(card.live.queryClient).state.dataUpdateCount,
            ).toBeGreaterThan(before),
          );
        };

        if (moment === "during its start") {
          const release = holdStage(wire, "start");
          await pressOnCard(name, "Connect");
          await waitFor(() => expect(wireCalls(wire, "start")).toHaveLength(2));
          await land();
          act(release);
        } else {
          await withHeldConnectorNotifications(async () => {
            await land();
            await pressOnCard(name, "Connect");
            await waitFor(() => expect(card.runner.launchUrls).toHaveLength(2));
          });
        }

        expect(
          await screen.findByText("Finish connecting in your browser"),
        ).toBeTruthy();
        await settled(card);
        expect(card.runner.launchUrls).toHaveLength(2);
        expect(
          wireCalls(wire, "start").filter((call) =>
            call.path.includes(`/${catalogueId}/`),
          ),
        ).toHaveLength(1);
        expect(wireCalls(wire, "prepare")[1].body.selection).toMatchObject({
          catalogueId,
          actionSnapshot: onScreen.actionSnapshot,
        });
        expect(screen.queryByRole("alert")).toBeNull();
      },
    );
  });

  it("opens nothing for Discord and says why on both cards when Slack fails and the reread after it fails too", async () => {
    harness.servicesRoute = () =>
      jsonResponse(200, { connectors: [rowOf("slack"), rowOf("discord")] });
    const wire = newReturnsWire(["slack", "discord"]);
    wire.start = (provider) =>
      provider === "slack" ? refusalResponse(503, "broker_unavailable") : null;
    const startDiscord = holdStage(wire, "start");
    const card = await mountCards({
      wire,
      catalogueId: "slack",
      peer: "discord",
      directory: proposalDirectory,
    });
    await pressOnCard("Discord", "Connect");
    await waitFor(() => expect(wireCalls(wire, "start")).toHaveLength(1));
    const failSlack = holdStage(wire, "start");
    await pressOnCard("Slack", "Connect");
    await waitFor(() => expect(wireCalls(wire, "start")).toHaveLength(2));

    harness.servicesRoute = () => jsonResponse(503, { code: "server_error" });
    act(failSlack);
    await waitFor(() => {
      expect(mountedServicesQuery(card.live.queryClient).state.status).toBe(
        "error",
      );
      expect(card.live.queryClient.isFetching()).toBe(0);
    });
    act(startDiscord);

    await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
    expect(firstCall(wire, "cancel").path).toBe(
      GITHUB_RETURN_PATHS.cancel(startedAttemptId(wire)),
    );
    await settled(card);
    expect(card.runner.launchUrls).toEqual([]);
    expect(within(proposalCard("Discord")).getByRole("alert").textContent).toBe(
      CHANGED_LINE,
    );
    expect(within(proposalCard("Slack")).getByRole("alert").textContent).toBe(
      UNAVAILABLE_LINE,
    );
  });
});

describe("a Connect that ends before a page opens", () => {
  it.each([
    {
      cause: "its draft expired before the start",
      arrange: (wire: ReturnsWire) => {
        wire.draftExpiresAtMs = () => Date.now() - 1;
      },
      starts: 0,
      line: EXPIRED_LINE,
    },
    {
      cause: "its sign-in page expired before it opened",
      arrange: (wire: ReturnsWire) => {
        wire.start = () =>
          jsonResponse(200, {
            attemptId: startedAttemptId(wire),
            phaseId: wire.phaseId,
            expiresAtMs: Date.now() - 1,
            result: SLACK_AUTHORIZE,
          });
      },
      starts: 1,
      line: EXPIRED_LINE,
    },
    {
      cause: "its start's answer was lost",
      arrange: (wire: ReturnsWire) => {
        wire.start = () => jsonResponse(502, {});
      },
      starts: 1,
      line: CONNECT_FAILED,
    },
  ])("says why when $cause", async ({ arrange, starts, line }) => {
    serveUnconnected("slack");
    const wire = newReturnsWire(["slack"]);
    arrange(wire);
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });

    await pressConnect("Slack");

    expect(await screen.findByText(line)).toBeTruthy();
    await settled(card);
    expect(wireCalls(wire, "start")).toHaveLength(starts);
    expect(wireCalls(wire, "cancel")).toHaveLength(1);
    expect(card.runner.launchUrls).toEqual([]);
    expect(screen.getByText(line)).toBeTruthy();
  });
});

async function refreshServices(card: MountedCard): Promise<void> {
  await act(async () => {
    await card.live.queryClient.invalidateQueries({ queryKey: scopeKey() });
  });
}

describe("the line a refused start leaves on its card", () => {
  async function refuseStart(status: number, code: string) {
    serveUnconnected("slack");
    const wire = newReturnsWire(["slack"]);
    wire.start = () => refusalResponse(status, code);
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });
    await pressConnect("Slack");
    await waitFor(() => expect(wireCalls(wire, "start")).toHaveLength(1));
    await settled(card);
    return card;
  }

  it("goes once the environment is no longer there for the person", async () => {
    const card = await refuseStart(409, "revision_conflict");
    expect(screen.getByText(CHANGED_LINE)).toBeTruthy();

    harness.servicesRoute = () => refusalResponse(404, "environment_not_found");
    await refreshServices(card);

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(proposalCard("Slack")).toBeTruthy();
  });

  it("goes once the card shows Connected", async () => {
    const card = await refuseStart(409, "revision_conflict");
    expect(screen.getByText(CHANGED_LINE)).toBeTruthy();

    harness.servicesRoute = () => jsonResponse(200, slackServices(true));
    await refreshServices(card);

    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is absent when the start was denied to the person and the list cannot be read", async () => {
    const card = await refuseStart(403, "environment_action_forbidden");

    harness.servicesRoute = () => jsonResponse(503, { code: "server_error" });
    await refreshServices(card);

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(proposalCard("Slack")).toBeTruthy();
    expect(card.runner.launchUrls).toEqual([]);
  });
});

describe("ConnectorProposalLive while the services read fails", () => {
  it.each([
    {
      name: "a 5xx answer",
      fail: (): Response | Promise<Response> =>
        jsonResponse(503, { code: "server_error" }),
    },
    {
      name: "a lost response",
      fail: (): Response | Promise<Response> =>
        Promise.reject(new TypeError("network")),
    },
  ])(
    "keeps only Cancel after $name and restores the waiting controls on a good read",
    async ({ fail }) => {
      let failing = false;
      harness.servicesRoute = () => (failing ? fail() : githubServices([]));
      const wire = newReturnsWire(["github"]);
      const card = await mountCard({
        wire,
        catalogueId: "github",
        directory: proposalDirectory,
      });
      await pressUntilWaiting(card, "GitHub");
      expect(
        screen.getByRole("button", { name: "Having trouble?" }),
      ).toBeTruthy();

      failing = true;
      await refreshServices(card);

      await waitFor(() =>
        expect(
          screen.queryByText("Finish connecting in your browser"),
        ).toBeNull(),
      );
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(
        screen.getByText(markedLine("Connect GitHub to Personal")),
      ).toBeTruthy();
      for (const name of ["Having trouble?", "Refresh"]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(/octo-/)).toBeNull();
      expect(wireCalls(wire, "cancel")).toEqual([]);
      expectNoVendorPage(card);

      failing = false;
      await refreshServices(card);

      expect(
        await screen.findByText("Finish connecting in your browser"),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Having trouble?" }),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    },
  );

  it("reads the list again during a sign-in that started while the last read had failed", async () => {
    let focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    let failing = false;
    harness.servicesRoute = () =>
      failing
        ? jsonResponse(503, { code: "server_error" })
        : githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    expect(await screen.findByRole("button", { name: "Connect" })).toBeTruthy();
    failing = true;
    await refreshServices(card);
    // The list can be read again, and nothing has read it yet.
    failing = false;

    await pressConnect("GitHub");
    await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByText("Finish connecting in your browser")).toBeNull();

    act(() => {
      focused = false;
      window.dispatchEvent(new Event("blur"));
    });
    act(() => {
      focused = true;
      window.dispatchEvent(new Event("focus"));
    });

    expect(
      await screen.findByText("Finish connecting in your browser"),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Having trouble?" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("cancels once from the Cancel that stays while the read is unavailable", async () => {
    let failing = false;
    harness.servicesRoute = () =>
      failing
        ? jsonResponse(503, { code: "server_error" })
        : githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");
    failing = true;
    await refreshServices(card);
    await waitFor(() =>
      expect(
        screen.queryByText("Finish connecting in your browser"),
      ).toBeNull(),
    );
    // The waiting controls' own Cancel is gone: press the one that stays.
    const cancel = await screen.findByRole("button", { name: "Cancel" });

    act(() => {
      fireEvent.click(cancel);
      fireEvent.click(cancel);
    });

    await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
    expect(firstCall(wire, "cancel").path).toBe(
      GITHUB_RETURN_PATHS.cancel(startedAttemptId(wire)),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull(),
    );
    expect(wireCalls(wire, "cancel")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(0);
  });

  it("leaves no dead Cancel after a cancel the outage refused, and offers to cancel again on a good read", async () => {
    let outage = false;
    harness.servicesRoute = () =>
      outage ? jsonResponse(503, { code: "server_error" }) : githubServices([]);
    const wire = newReturnsWire(["github"]);
    wire.cancel = () =>
      outage
        ? jsonResponse(503, { code: "server_error" })
        : { kind: "cancelled" };
    wire.status = () =>
      outage
        ? jsonResponse(503, { code: "server_error" })
        : { kind: "waiting" };
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");
    outage = true;
    await refreshServices(card);
    await waitFor(() =>
      expect(
        screen.queryByText("Finish connecting in your browser"),
      ).toBeNull(),
    );
    // The waiting controls' own Cancel is gone: press the one that stays.
    const cancel = await screen.findByRole("button", { name: "Cancel" });

    fireEvent.click(cancel);

    await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
    // The cancel and the status read that follows it are one operation: settle
    // on its idle edge, then no Cancel may be left to press.
    await waitFor(() =>
      expect(
        card.live.queryClient.isMutating({
          mutationKey: environmentMutationKeys.connectorReturn(),
        }),
      ).toBe(0),
    );
    expect(wireCalls(wire, "status")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(wireCalls(wire, "cancel")).toHaveLength(1);

    outage = false;
    await refreshServices(card);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(await screen.findByText("Couldn't cancel")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel again" })).toBeTruthy();
    expect(wireCalls(wire, "cancel")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(0);
  });

  it("keeps only Cancel while the read is unavailable, and shows the wait again on a good read", async () => {
    harness.servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");
    harness.servicesRoute = () => jsonResponse(503, { code: "server_error" });

    await refreshServices(card);

    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expectNoVendorPage(card);

    harness.servicesRoute = () => githubServices([]);
    await refreshServices(card);

    expect(
      await screen.findByText("Finish connecting in your browser"),
    ).toBeTruthy();
    expect(wireCalls(wire, "start")).toHaveLength(1);
  });

  it.each([
    { status: 401, code: "unauthorized" },
    { status: 403, code: "environment_action_forbidden" },
    { status: 404, code: "environment_not_found" },
  ])(
    "hides every private control, including Cancel, after a $status refusal",
    async ({ status, code }) => {
      harness.servicesRoute = () => githubServices([]);
      const wire = newReturnsWire(["github"]);
      const card = await mountCard({
        wire,
        catalogueId: "github",
        directory: proposalDirectory,
      });
      await pressUntilWaiting(card, "GitHub");
      harness.servicesRoute = () => jsonResponse(status, { code });

      await refreshServices(card);

      await waitFor(() =>
        expect(
          screen.queryByText("Finish connecting in your browser"),
        ).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(/octo-/)).toBeNull();
      expect(wireCalls(wire, "cancel")).toEqual([]);
      expectNoVendorPage(card);
    },
  );
});
