import {
  installLiveHarness,
  proposalDirectory,
  harness,
  scopeKey,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import {
  newReturnsWire,
  wireCalls,
  firstCall,
  holdStage,
  serveUnconnected,
  startedAttemptId,
  teamViewerDirectory,
  mountCard,
  refreshSession,
  settled,
  pressConnect,
} from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GITHUB_CONNECT_COPY } from "@traycer/protocol/environment/connector-installs";
import { connectRefusalLine } from "@/components/settings/environment/connector-refusal";
import { useAuthStore } from "@/stores/auth/auth-store";
import { GITHUB_RETURN_PATHS } from "@/components/settings/environment/__tests__/environment-connectors-support";
import { jsonResponse } from "@/hooks/environment/__tests__/own-environment-authn-test-support";

installLiveHarness();

it("opens nothing and cancels GitHub's start once when the person becomes a viewer while the environment list loads", async () => {
  serveUnconnected("github");
  const wire = newReturnsWire(["github"]);
  const releaseStart = holdStage(wire, "start");
  const card = await mountCard({
    wire,
    catalogueId: "github",
    directory: proposalDirectory,
  });
  await pressConnect("GitHub");
  await waitFor(() => expect(wireCalls(wire, "start")).toHaveLength(1));

  const list = Promise.withResolvers<void>();
  wire.directoryGate = list.promise;
  // The list is read for the person's teams, so another team loads a new one.
  act(() =>
    useAuthStore.setState({
      shareableTeams: [{ teamId: "team-9", slug: "nine", avatarUrl: null }],
    }),
  );
  await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(2));
  card.live.makeViewer();
  act(releaseStart);

  await waitFor(() => expect(card.live.queryClient.isMutating()).toBe(0));
  expect(card.live.queryClient.isFetching()).toBe(2);
  expect(card.runner.launchUrls).toEqual([]);
  await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));

  act(list.resolve);
  await settled(card);
  expect(card.runner.launchUrls).toEqual([]);
  expect(wireCalls(wire, "cancel")).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

describe.each([
  { stage: "prepare", starts: 0 },
  { stage: "start", starts: 1 },
])(
  "ConnectorProposalLive while its $stage is answered",
  ({ stage, starts }) => {
    it.each([
      { catalogueId: "slack", name: "Slack", retire: "dismissed" },
      { catalogueId: "slack", name: "Slack", retire: "replaced" },
      { catalogueId: "slack", name: "Slack", retire: "closed" },
      { catalogueId: "slack", name: "Slack", retire: "read-only" },
      { catalogueId: "slack", name: "Slack", retire: "moved" },
      { catalogueId: "slack", name: "Slack", retire: "denied access" },
      { catalogueId: "github", name: "GitHub", retire: "dismissed" },
      { catalogueId: "github", name: "GitHub", retire: "replaced" },
    ])(
      "opens nothing and cancels the $name attempt without a line once its card is $retire",
      async ({ catalogueId, name, retire }) => {
        serveUnconnected(catalogueId);
        const wire = newReturnsWire([catalogueId]);
        const release = holdStage(wire, stage);
        const card = await mountCard({
          wire,
          catalogueId,
          directory: proposalDirectory,
        });

        await pressConnect(name);
        await waitFor(() => expect(wireCalls(wire, stage)).toHaveLength(1));
        if (retire === "dismissed") card.live.dismissPrimary();
        else if (retire === "replaced")
          card.live.replacePrimaryBlock("block-2");
        else if (retire === "closed") card.live.unmountPrimary();
        else if (retire === "read-only") card.live.makeViewer();
        else if (retire === "moved") card.live.moveHost("host-2");
        else {
          harness.servicesRoute = () =>
            jsonResponse(403, { code: "environment_action_forbidden" });
          await act(() =>
            card.live.queryClient.refetchQueries({ queryKey: scopeKey() }),
          );
        }
        act(release);

        await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
        expect(firstCall(wire, "cancel").path).toBe(
          GITHUB_RETURN_PATHS.cancel(startedAttemptId(wire)),
        );
        await settled(card);
        expect(wireCalls(wire, "start")).toHaveLength(starts);
        expect(card.runner.launchUrls).toEqual([]);
        expect(card.runner.saved()).toEqual([]);
        expect(screen.queryByRole("alert")).toBeNull();
        expect(card.botRefreshes()).toBe(0);
      },
    );

    it("opens nothing and leaves no line when a refreshed session finds the person may only view", async () => {
      serveUnconnected("github");
      const wire = newReturnsWire(["github"]);
      const release = holdStage(wire, stage);
      wire.teamRole = "editor";
      const card = await mountCard({
        wire,
        catalogueId: "github",
        directory: {
          environments: [
            { ...teamViewerDirectory.environments[0], label: "Personal" },
          ],
        },
      });
      await pressConnect("GitHub");
      await waitFor(() => expect(wireCalls(wire, stage)).toHaveLength(1));

      wire.teamRole = "viewer";
      await refreshSession();
      await waitFor(() => expect(card.live.queryClient.isFetching()).toBe(0));
      act(release);

      await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
      await settled(card);
      expect(wireCalls(wire, "start")).toHaveLength(starts);
      expect(card.runner.launchUrls).toEqual([]);
      // The card now speaks to a person who may only view, with no Connect.
      expect(
        screen.getByText("You can't change connectors in Personal", {
          exact: false,
        }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("opens nothing once the person signed out", async () => {
      serveUnconnected("slack");
      const wire = newReturnsWire(["slack"]);
      const release = holdStage(wire, stage);
      const card = await mountCard({
        wire,
        catalogueId: "slack",
        directory: proposalDirectory,
      });
      await pressConnect("Slack");
      await waitFor(() => expect(wireCalls(wire, stage)).toHaveLength(1));

      act(() => useAuthStore.setState({ status: "signed-out" }));
      act(release);
      await settled(card);

      expect(wireCalls(wire, "start")).toHaveLength(starts);
      expect(card.runner.launchUrls).toEqual([]);
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
      {
        catalogueId: "slack",
        name: "Slack",
        line: connectRefusalLine("revision_conflict"),
      },
      {
        catalogueId: "github",
        name: "GitHub",
        line: GITHUB_CONNECT_COPY.changed,
      },
    ])(
      "says $name changed and cancels the attempt when the same person's session refreshes",
      async ({ catalogueId, name, line }) => {
        serveUnconnected(catalogueId);
        const wire = newReturnsWire([catalogueId]);
        const release = holdStage(wire, stage);
        const card = await mountCard({
          wire,
          catalogueId,
          directory: proposalDirectory,
        });
        await pressConnect(name);
        await waitFor(() => expect(wireCalls(wire, stage)).toHaveLength(1));

        await refreshSession();
        act(release);

        expect(await screen.findByText(line)).toBeTruthy();
        await waitFor(() => expect(wireCalls(wire, "cancel")).toHaveLength(1));
        await settled(card);
        expect(wireCalls(wire, "start")).toHaveLength(starts);
        expect(card.runner.launchUrls).toEqual([]);
        expect(screen.getByText(line)).toBeTruthy();
      },
    );
  },
);
