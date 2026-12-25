import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  installLiveHarness,
  ENVIRONMENT_ID,
  proposalDirectory,
  harness,
  scopeKey,
  servicesAnswer,
  renderLive,
  environmentAnswer,
  PERSONAL_ID,
  renderFocusedConnectorLive,
  expectNoUrlOrReason,
  githubServices,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import {
  PHASE_TWO,
  PHASE_THREE,
  SECOND_NONCE,
  LAUNCH_URL,
  GITHUB_ACCOUNT,
  newReturnsWire,
  refusalResponse,
  wireCalls,
  returnSteps,
  firstCall,
  startedAttemptId,
  renderedRow,
  renderedGithubRow,
  heldState,
  expectNoVendorPage,
  mountCard,
  holdNextServices,
  pressConnect,
  pressUntilWaiting,
  githubReturn,
  githubPicker,
  teamViewerDirectory,
} from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_RETRY_LINK_CAPABILITY,
  GITHUB_CONNECT_COPY,
} from "@traycer/protocol/environment/connector-installs";
import { type UnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_RETURN_PATHS,
  GITHUB_SELECTION_VERSION,
  githubAccount,
  githubCandidate,
  githubChooseResult,
  githubConnectedResult,
  githubRow,
  githubSelection,
  releasedGithubRow,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import { LAUNCH_PATH } from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import {
  installOwnEnvironmentTransport,
  jsonResponse,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";

installLiveHarness();

describe("ConnectorProposalLive GitHub", () => {
  it("hands connect the rendered GitHub row and starts nothing itself", async () => {
    const connect = vi.fn<UnifiedConnectorConnect>();
    harness.servicesRoute = () => githubServices([]);
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      catalogueId: "github",
    });

    expect(
      await screen.findByText(markedLine("Connect GitHub to Personal")),
    ).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(connect).not.toHaveBeenCalled();
    fireEvent.click(button);

    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    const input = connect.mock.calls[0][0];
    expect(input.environmentId).toBe(ENVIRONMENT_ID);
    expect(input.catalogueId).toBe("github");
    expect(input.row).toBe(renderedRow("github"));
    expect("github" in input.row && input.row.github.selectionVersion).toBe(
      GITHUB_SELECTION_VERSION,
    );
    expect(typeof input.githubConnected).toBe("function");
    expect(
      harness.transport?.requests.filter((request) =>
        request.url.pathname.includes("/connector-returns"),
      ),
    ).toEqual([]);
    expectNoUrlOrReason();
  });

  it("prepares the selection frozen from the rendered row and starts once under the github-connect capability", async () => {
    harness.servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    await pressUntilWaiting(card, "GitHub");

    expect(returnSteps(wire)).toEqual([
      "GET capabilities",
      "POST github/prepare",
      "POST github/start",
    ]);
    const prepare = firstCall(wire, "prepare");
    const start = firstCall(wire, "start");
    expect(prepare.path).toBe(GITHUB_RETURN_PATHS.prepare);
    expect(start.path).toBe(GITHUB_RETURN_PATHS.start);
    for (const call of [prepare, start]) {
      expect(call.headers.get(GITHUB_CAPABILITY_HEADER.name)).toBe(
        `${GITHUB_CAPABILITY_HEADER.value},${CONNECTOR_RETRY_LINK_CAPABILITY}`,
      );
    }
    expect(prepare.body).toMatchObject({
      purpose: "install",
      selection: githubSelection(renderedGithubRow()),
    });
    expect(start.body.attemptId).toBe(prepare.body.attemptId);
    // Only the launcher opens: the GitHub page itself never reaches the app.
    expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
    expect(screen.queryByText(/link my account/i)).toBeNull();
    expectNoVendorPage(card);
  });

  it("starts one attempt for two presses in one tick", async () => {
    harness.servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    expect(
      await screen.findByText(markedLine("Connect GitHub to Personal")),
    ).toBeTruthy();
    const button = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(button).toHaveProperty("disabled", false));

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(card.runner.launchUrls).toHaveLength(1));
    expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
    expect(wireCalls(wire, "prepare")).toHaveLength(1);
    expect(wireCalls(wire, "start")).toHaveLength(1);
    expect(card.runner.launchUrls).toEqual([LAUNCH_URL]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses before the capability read when the list moved since the card rendered", async () => {
    let moved = false;
    harness.servicesRoute = () => {
      const row = githubRow([], false);
      return jsonResponse(200, {
        connectors: [
          {
            ...row,
            github: {
              ...row.github,
              selectionVersion: moved
                ? "6".repeat(64)
                : GITHUB_SELECTION_VERSION,
            },
          },
        ],
      });
    };
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    expect(
      await screen.findByText(markedLine("Connect GitHub to Personal")),
    ).toBeTruthy();
    const readsBefore = harness.servicesCalls.length;
    moved = true;

    await pressConnect("GitHub");

    expect(
      await screen.findByText("The GitHub connection changed. Try again."),
    ).toBeTruthy();
    // The press read the list again, and that read refused it.
    expect(harness.servicesCalls.length).toBeGreaterThan(readsBefore);
    expect(wire.calls).toEqual([]);
    expect(card.runner.launchUrls).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
  });

  it("starts once when an unchanged reread lands during the press's own read", async () => {
    harness.servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });
    expect(
      await screen.findByText(markedLine("Connect GitHub to Personal")),
    ).toBeTruthy();
    const own = holdNextServices();
    await pressConnect("GitHub");
    await own.asked();

    await act(() =>
      card.live.queryClient.invalidateQueries({ queryKey: scopeKey() }),
    );
    own.release();

    await waitFor(() => expect(card.runner.launchUrls).toEqual([LAUNCH_URL]));
    expect(wireCalls(wire, "start")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offers no Connect and reads no capability for the released row shape", async () => {
    harness.servicesRoute = () =>
      jsonResponse(200, { connectors: [releasedGithubRow()] });
    const connect = vi.fn<UnifiedConnectorConnect>();
    const live = renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect,
      dismiss: vi.fn(),
      catalogueId: "github",
    });

    await waitFor(() =>
      expect(harness.servicesCalls).toContain(ENVIRONMENT_ID),
    );
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(connect).not.toHaveBeenCalled();
    expect(
      harness.transport?.requests.filter((request) =>
        request.url.pathname.includes("/connector-returns"),
      ),
    ).toEqual([]);
  });

  it("refuses before any write when the deployment lacks the GitHub capability", async () => {
    harness.servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["slack"]);
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });

    await pressConnect("GitHub");

    expect(
      await screen.findByText(
        "Connecting is temporarily unavailable. Try again in a few minutes.",
      ),
    ).toBeTruthy();
    expect(returnSteps(wire)).toEqual(["GET capabilities"]);
    expect(card.runner.launchUrls).toEqual([]);
  });

  it("shows the update line for a start refused with 409 connector_app_update_required", async () => {
    harness.servicesRoute = () => githubServices([]);
    const wire = newReturnsWire(["github"]);
    wire.start = () => refusalResponse(409, "connector_app_update_required");
    const card = await mountCard({
      wire,
      catalogueId: "github",
      directory: proposalDirectory,
    });

    await pressConnect("GitHub");

    expect(
      await screen.findByText("Update Traycer to connect GitHub."),
    ).toBeTruthy();
    expect(returnSteps(wire)).toEqual([
      "GET capabilities",
      "POST github/prepare",
      "POST github/start",
    ]);
    expect(card.runner.launchUrls).toEqual([]);
    expect(card.botRefreshes()).toBe(0);
  });

  it.each([
    {
      name: "a team viewer",
      directory: teamViewerDirectory,
      canEdit: true,
      viewer: false,
      explained: true,
      label: "Acme",
    },
    {
      name: "a non-editor",
      directory: proposalDirectory,
      canEdit: false,
      viewer: false,
      explained: false,
      label: "Personal",
    },
    {
      name: "a chat viewer",
      directory: proposalDirectory,
      canEdit: true,
      viewer: true,
      explained: false,
      label: "Personal",
    },
  ])(
    "offers $name no GitHub Connect, destination or picker",
    async (access) => {
      harness.transport?.restore();
      const installed = installOwnEnvironmentTransport(
        (request) => servicesAnswer(request),
        { environments: access.directory.environments },
      );
      harness.transport = installed;
      harness.servicesRoute = () => githubServices([]);
      const live = renderLive({
        environmentResolver: environmentAnswer(ENVIRONMENT_ID),
        connect: vi.fn<UnifiedConnectorConnect>(),
        dismiss: vi.fn(),
        catalogueId: "github",
        canEdit: access.canEdit,
        viewer: access.viewer,
      });

      expect(await screen.findByText("GitHub")).toBeTruthy();
      await waitFor(() =>
        expect(harness.servicesCalls).toContain(ENVIRONMENT_ID),
      );
      await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
      // The environment directory was read, so the card was judged on its role.
      expect(
        installed.requests.some(
          (request) => request.url.pathname === "/api/environments",
        ),
      ).toBe(true);
      // Only the person who may answer the bot, but not change connectors,
      // is told why, and is given the words to pass on.
      expect(
        screen.queryByText(markedLine(`Connect GitHub to ${access.label}`)) !==
          null,
      ).toBe(access.explained);
      expect(
        screen.queryByText(
          `Can you connect GitHub to ${access.label} in Traycer?`,
        ) !== null,
      ).toBe(access.explained);
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(screen.queryByText("Choose a GitHub account")).toBeNull();
    },
  );

  it("keeps the connected account out of a viewer's card", async () => {
    harness.servicesRoute = () => githubServices([GITHUB_ACCOUNT]);
    renderLive({
      environmentResolver: environmentAnswer(ENVIRONMENT_ID),
      connect: vi.fn<UnifiedConnectorConnect>(),
      dismiss: vi.fn(),
      catalogueId: "github",
      viewer: true,
    });

    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(screen.getByText("GitHub")).toBeTruthy();
    expect(screen.queryByText(/octo-1/)).toBeNull();
    expect(screen.queryByText(markedLine(/Connect GitHub to/))).toBeNull();
  });

  it("keeps the Focused GitHub subject catalogue-only for a viewer", async () => {
    const live = renderFocusedConnectorLive({
      canEdit: true,
      viewer: true,
      toolsStatus: "disconnected",
      catalogueId: "github",
    });

    expect(await screen.findByText("GitHub")).toBeTruthy();
    await waitFor(() => expect(harness.servicesCalls).toContain(PERSONAL_ID));
    await waitFor(() => expect(live.queryClient.isFetching()).toBe(0));
    expect(screen.queryByText(markedLine(/Connect GitHub to/))).toBeNull();
    expect(screen.queryByText(/octo-1/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Choose a GitHub account")).toBeNull();
  });

  describe("picker", () => {
    it("shows the approved accounts and posts the chosen installation with the current phase", async () => {
      const { card, wire, serve } = await githubPicker(true);

      for (const name of ["candidate-1", "candidate-2", "Another account"]) {
        expect(screen.getByRole("button", { name })).toBeTruthy();
      }
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
      expect(wireCalls(wire, "redeem")).toHaveLength(1);
      expect(wireCalls(wire, "choose")).toEqual([]);

      serve([GITHUB_ACCOUNT]);
      wire.choose = () => githubConnectedResult(GITHUB_ACCOUNT);
      fireEvent.click(screen.getByRole("button", { name: "candidate-1" }));

      await waitFor(() => expect(wireCalls(wire, "choose")).toHaveLength(1));
      const choose = firstCall(wire, "choose");
      expect(choose.path).toBe(
        GITHUB_RETURN_PATHS.choose(startedAttemptId(wire)),
      );
      const { verifier, ...chosen } = choose.body;
      expect(typeof verifier).toBe("string");
      expect(chosen).toEqual({
        phaseId: PHASE_TWO,
        choice: {
          kind: "github",
          installationId: githubCandidate(1).installationId,
        },
      });
      await waitFor(() => expect(card.botRefreshes()).toBe(1));
      expect(await screen.findByText(/Connected.*octo-1/)).toBeTruthy();
      expect(screen.queryByText("Choose a GitHub account")).toBeNull();
      expectNoVendorPage(card);
    });

    it.each([true, false])(
      "offers Another account only when it is allowed (allowAnother %s)",
      async (allowAnother) => {
        const { card, wire } = await githubPicker(allowAnother);

        const another = screen.queryByRole("button", {
          name: "Another account",
        });
        expect(another !== null).toBe(allowAnother);
        if (another === null) return;

        wire.phaseId = PHASE_THREE;
        wire.choose = () => ({
          kind: "authorize",
          url: GITHUB_AUTHORIZE_URL,
          launchNonce: SECOND_NONCE,
        });
        fireEvent.click(another);

        await waitFor(() => expect(wireCalls(wire, "choose")).toHaveLength(1));
        // A failed dispatch would show the browser line instead of a second launch.
        await waitFor(() => {
          expect(
            screen.queryByText(GITHUB_CONNECT_COPY.browserFailed),
          ).toBeNull();
          expect(card.runner.launchUrls).toHaveLength(2);
        });
        expect(card.runner.launchUrls[1]).toBe(
          `https://authn.example.test${LAUNCH_PATH}#${SECOND_NONCE}`,
        );
        expect(firstCall(wire, "choose").body).toMatchObject({
          phaseId: PHASE_TWO,
          choice: { kind: "github-another" },
        });
        expect(await screen.findByText("Waiting for GitHub")).toBeTruthy();
        expect(screen.queryByText("Choose a GitHub account")).toBeNull();
        expectNoVendorPage(card);
      },
    );

    it.each(["a chat viewer", "a non-editor"])(
      "retires the picker when the card turns to %s",
      async (viewer) => {
        const { card, wire } = await githubPicker(true);

        if (viewer === "a chat viewer") card.live.makeViewer();
        else card.live.makeNonEditor();

        expect(screen.queryByText("Choose a GitHub account")).toBeNull();
        expect(
          screen.queryByRole("button", { name: "candidate-1" }),
        ).toBeNull();
        expect(wireCalls(wire, "choose")).toEqual([]);
      },
    );

    it("sends nothing from a button of an earlier phase", async () => {
      const { wire, serve } = await githubPicker(true);
      const earlier = screen.getByRole("button", { name: "candidate-1" });

      // A status read moves the attempt to a new phase with one account.
      wire.phaseId = PHASE_THREE;
      wire.status = () => githubChooseResult([githubCandidate(1)], false);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(wireCalls(wire, "status")).toHaveLength(1));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Another account" }),
        ).toBeNull(),
      );

      fireEvent.click(earlier);
      expect(wireCalls(wire, "choose")).toEqual([]);

      serve([GITHUB_ACCOUNT]);
      wire.choose = () => githubConnectedResult(GITHUB_ACCOUNT);
      fireEvent.click(
        await screen.findByRole("button", { name: "candidate-1" }),
      );
      await waitFor(() => expect(wireCalls(wire, "choose")).toHaveLength(1));
      expect(firstCall(wire, "choose").body).toMatchObject({
        phaseId: PHASE_THREE,
      });
    });
  });

  describe("return", () => {
    it("shows Connected with the account only after a fresh read holds the committed link", async () => {
      const { card, trace } = await githubReturn({
        after: [GITHUB_ACCOUNT],
        result: githubConnectedResult(GITHUB_ACCOUNT),
        cached: null,
      });

      await waitFor(() => expect(card.botRefreshes()).toBe(1));
      expect(await screen.findByText(/Connected.*octo-1/)).toBeTruthy();
      // A list read began after the redeem answered, and settled the card.
      expect(trace.slice(trace.indexOf("redeem") + 1)).toContain("services");
      expect(screen.queryByText("Waiting for GitHub")).toBeNull();
      expect(screen.queryByText(/link my account/i)).toBeNull();
      expectNoVendorPage(card);
    });

    it("accepts a fresh account whose revision moved past the committed one", async () => {
      const { card } = await githubReturn({
        after: [githubAccount(1, { revision: 5 })],
        result: githubConnectedResult(GITHUB_ACCOUNT),
        cached: null,
      });

      await waitFor(() => expect(card.botRefreshes()).toBe(1));
      expect(await screen.findByText(/Connected.*octo-1/)).toBeTruthy();
    });

    it.each([
      {
        name: "another link",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, {
          linkId: "aaaaaaaa-0000-4000-8000-000000000001",
        }),
      },
      {
        name: "another ownership generation",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, {
          ownershipGeneration: "bbbbbbbb-0000-4000-8000-000000000001",
        }),
      },
      {
        name: "another install key",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, { installKey: `github:${"7".repeat(64)}` }),
      },
      {
        name: "an older revision",
        committed: githubAccount(1, { revision: 3 }),
        fresh: githubAccount(1, { revision: 2 }),
      },
      {
        name: "an account still awaiting approval",
        committed: GITHUB_ACCOUNT,
        fresh: githubAccount(1, { status: "awaiting_approval" }),
      },
    ])(
      "does not connect when the fresh read holds $name",
      async ({ committed, fresh }) => {
        const { card, trace } = await githubReturn({
          after: [fresh],
          result: githubConnectedResult(committed),
          cached: null,
        });

        expect(
          await screen.findByText("The GitHub connection changed. Try again."),
        ).toBeTruthy();
        expect(trace.slice(trace.indexOf("redeem") + 1)).toContain("services");
        expect(card.botRefreshes()).toBe(0);
        expect(screen.queryByText(/Connected/)).toBeNull();
      },
    );

    it("reads the list again after the return instead of trusting a cached matching row", async () => {
      const { card, trace } = await githubReturn({
        after: [
          githubAccount(1, { linkId: "aaaaaaaa-0000-4000-8000-000000000001" }),
        ],
        result: githubConnectedResult(GITHUB_ACCOUNT),
        cached: [GITHUB_ACCOUNT],
      });

      expect(
        await screen.findByText("The GitHub connection changed. Try again."),
      ).toBeTruthy();
      expect(trace.slice(trace.indexOf("redeem") + 1)).toContain("services");
      expect(card.botRefreshes()).toBe(0);
      expect(screen.queryByText(/Connected/)).toBeNull();
    });

    it("does not connect on awaiting_approval and refreshes no bot read", async () => {
      const { card, wire } = await githubReturn({
        after: [],
        result: GITHUB_AWAITING_RESULT,
        cached: null,
      });

      await waitFor(() => expect(wireCalls(wire, "redeem")).toHaveLength(1));
      await waitFor(() =>
        expect(screen.queryByText("Waiting for GitHub")).toBeNull(),
      );
      expect(screen.queryByText(/Connected/)).toBeNull();
      expect(card.botRefreshes()).toBe(0);
      expect(
        await screen.findByRole("button", { name: "Connect" }),
      ).toBeTruthy();
    });

    it.each([
      {
        code: "connector_access_denied",
        extra: {},
        line: "GitHub denied access.",
      },
      {
        code: "connector_state_expired",
        extra: {},
        line: "This request expired. Connect again.",
      },
      {
        code: "revision_conflict",
        extra: {},
        line: "The GitHub connection changed. Try again.",
      },
      {
        code: "github_identity_mismatch",
        extra: {},
        line: "Couldn't connect",
      },
      {
        code: "github_owner_required",
        extra: {},
        line: "Only an owner of this account on GitHub can connect it here.",
      },
    ])(
      "shows the approved line for $code without a label: $line",
      async ({ code, extra, line }) => {
        const { card } = await githubReturn({
          after: [],
          result: { kind: "refused", code, reason: null, ...extra },
          cached: null,
        });

        expect(await screen.findByText(line)).toBeTruthy();
        expect(screen.queryByText(/Connected/)).toBeNull();
        expect(card.botRefreshes()).toBe(0);
        expectNoUrlOrReason();
      },
    );

    it.each([
      {
        code: "github_identity_mismatch",
        extra: { linkedLogin: "octo-1" },
        login: "octo-1",
        line: "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.",
      },
      {
        code: "github_owner_required",
        extra: { accountLogin: "octo-2" },
        login: "octo-2",
        line: "Only an owner of octo-2 on GitHub can connect it here.",
      },
    ])(
      "shows the approved line for $code with its label: $line",
      async ({ code, extra, login, line }) => {
        const { card } = await githubReturn({
          after: [],
          result: { kind: "refused", code, reason: null, ...extra },
          cached: null,
        });

        expect(await screen.findByText(line)).toBeTruthy();
        expect(screen.queryByText(/Connected/)).toBeNull();
        expect(card.botRefreshes()).toBe(0);
        // The login rides only in the line, never in the cache, store or reason.
        expect(heldState(card.live.queryClient)).not.toContain(login);
        expect(JSON.stringify(card.runner.saved())).not.toContain(login);
        expectNoUrlOrReason();
      },
    );
  });
});
