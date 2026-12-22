import {
  installLiveHarness,
  proposalDirectory,
  harness,
  deferred,
  expectNoUrlOrReason,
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
  slackServices,
  expectNoVendorPage,
  type MountedCard,
  mountCard,
  pressConnect,
  pressUntilWaiting,
  deliverReturn,
  githubPicker,
} from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  EMPTY_ACTION_SNAPSHOT,
  GITHUB_RETURN_PATHS,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { toast } from "sonner";
import { jsonResponse } from "@/hooks/environment/__tests__/own-environment-authn-test-support";

installLiveHarness();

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
    expect(screen.queryByText("Waiting for Slack")).toBeNull();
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
    expect(screen.getByText("Waiting for Slack")).toBeTruthy();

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

  it.each([
    { catalogueId: "slack", name: "Slack", retire: "dismissed" },
    { catalogueId: "slack", name: "Slack", retire: "replaced" },
    { catalogueId: "github", name: "GitHub", retire: "dismissed" },
    { catalogueId: "github", name: "GitHub", retire: "replaced" },
  ])(
    "starts nothing and cancels the $name attempt once its card is $retire during prepare",
    async ({ catalogueId, name, retire }) => {
      harness.servicesRoute = () =>
        catalogueId === "slack"
          ? jsonResponse(200, slackServices(false))
          : githubServices([]);
      const wire = newReturnsWire([catalogueId]);
      const gate = deferred<void>();
      wire.prepareGate = gate.promise;
      const card = await mountCard({
        wire,
        catalogueId,
        directory: proposalDirectory,
      });

      await pressConnect(name);
      await waitFor(() => expect(wireCalls(wire, "prepare")).toHaveLength(1));
      // The capability read and the list read ran before the card retired.
      expect(returnSteps(wire)).toEqual([
        "GET capabilities",
        `POST ${catalogueId}/prepare`,
      ]);
      if (retire === "dismissed") card.live.dismissPrimary();
      else card.live.replacePrimaryBlock("block-2");
      await act(async () => {
        gate.resolve();
        await gate.promise;
      });

      await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
      expect(firstCall(wire, "cancel").path).toBe(
        GITHUB_RETURN_PATHS.cancel(startedAttemptId(wire)),
      );
      expect(wireCalls(wire, "start")).toEqual([]);
      expect(card.runner.launchUrls).toEqual([]);
      expect(card.botRefreshes()).toBe(0);
    },
  );

  it("finishes an attempt already waiting when its card is dismissed, without showing the card", async () => {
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
    // refreshes the app's reads while the retired card stays gone.
    await waitFor(() => expect(wireCalls(wire, "redeem")).toHaveLength(1));
    await waitFor(() => expect(card.botRefreshes()).toBe(1));
    expect(screen.queryByTestId("connector-proposal")).toBeNull();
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

describe("ConnectorProposalLive while the services read fails", () => {
  const refreshServices = async (card: MountedCard): Promise<void> => {
    await act(async () => {
      await card.live.queryClient.invalidateQueries({ queryKey: scopeKey() });
    });
  };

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
      expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();

      failing = true;
      await refreshServices(card);

      await waitFor(() =>
        expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
      );
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.getByText("Connect GitHub to Personal")).toBeTruthy();
      for (const name of ["Copy link", "Enter return code", "Refresh"]) {
        expect(screen.queryByRole("button", { name })).toBeNull();
      }
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(/octo-/)).toBeNull();
      expect(wireCalls(wire, "cancel")).toEqual([]);
      expectNoVendorPage(card);

      failing = false;
      await refreshServices(card);

      expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Copy link" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    },
  );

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
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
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

  it("leaves no dead Cancel after a cancel the outage refused, and restores the waiting controls on a good read", async () => {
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
      expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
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

    expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(wireCalls(wire, "cancel")).toHaveLength(1);
    expect(card.botRefreshes()).toBe(0);
  });

  it("shows no picker, login or vendor page while the read is unavailable, and restores the picker on a good read", async () => {
    const { card, wire } = await githubPicker(true);
    harness.servicesRoute = () => jsonResponse(503, { code: "server_error" });

    await refreshServices(card);

    await waitFor(() =>
      expect(screen.queryByText("Choose a GitHub account")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByText(/candidate-/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Another account" }),
    ).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(wireCalls(wire, "choose")).toEqual([]);
    expectNoVendorPage(card);

    harness.servicesRoute = () => githubServices([]);
    await refreshServices(card);

    expect(await screen.findByText("Choose a GitHub account")).toBeTruthy();
    expect(screen.getByRole("button", { name: "candidate-1" })).toBeTruthy();
  });

  it.each([
    { status: 401, code: "unauthorized" },
    { status: 403, code: "environment_action_forbidden" },
    { status: 404, code: "environment_not_found" },
  ])(
    "hides every private control, including Cancel, after a $status refusal",
    async ({ status, code }) => {
      const { card, wire } = await githubPicker(true);
      harness.servicesRoute = () => jsonResponse(status, { code });

      await refreshServices(card);

      await waitFor(() =>
        expect(screen.queryByText("Choose a GitHub account")).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      expect(screen.queryByText(/candidate-/)).toBeNull();
      expect(screen.queryByText(/Waiting for/)).toBeNull();
      expect(screen.queryByText(/octo-/)).toBeNull();
      expect(wireCalls(wire, "cancel")).toEqual([]);
      expect(wireCalls(wire, "choose")).toEqual([]);
      expectNoVendorPage(card);
    },
  );
});
