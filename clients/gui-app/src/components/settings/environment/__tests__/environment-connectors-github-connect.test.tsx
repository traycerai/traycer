import {
  MOVED_SELECTION_VERSION,
  WAITING_LINE,
  FAILED_LINE,
  CHANGED_LINE,
  UPDATE_LINE,
  DENIED_LINE,
  EXPIRED_LINE,
  CONNECT_ANOTHER,
  ATTEMPT_ID,
  verifierShape,
  RECEIPT,
  PROVIDERS_WITHOUT_GITHUB,
  type World,
  newWorld,
  json,
  rowOf,
  requestsTo,
  servicesReads,
  topConnect,
  accountItem,
  answerWithAccounts,
  comeBack,
  carriesGithubCapability,
  mountGithubReturns,
  renderPage,
  renderServiceVisit,
  githubItem,
  spinningButtons,
} from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  deliverConnectorReturn,
  refreshConnectorReturns,
} from "@/components/settings/environment/connector-return-broker";
import { connectorServicesEnvironmentKey } from "@/hooks/environment/use-connector-services";
import type { TeamPageHarness } from "./team-configuration-test-support";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { openConnectorAuthorization } from "./environment-mcp-servers-test-support";
import {
  defaultSlackDisconnectedService,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_AUTHORIZE_URL,
  GITHUB_LINKED_RESULT,
  GITHUB_PATHS,
  GITHUB_RETURN_PATHS,
  githubAccount,
  githubConnectedResult,
  githubRow,
  githubSelection,
} from "./environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  wireEnvelope,
  wireJson,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

describe("GitHub Connect over the return wire", () => {
  /** Every value a press holds privately: none may reach the cache, a mutation or the page. */
  function leaked(harness: TeamPageHarness): string {
    return JSON.stringify([
      document.body.textContent,
      harness.queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
      harness.queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state.variables),
    ]);
  }

  it.each([
    {
      title: "the capability list lacks github",
      overrides: { providers: PROVIDERS_WITHOUT_GITHUB },
      released: false,
    },
    {
      title: "the capability read is not found",
      overrides: { capabilities: () => wireRefusal(404, "not_found", null) },
      released: false,
    },
    {
      title: "the capability read is unavailable",
      overrides: { capabilities: () => wireJson(503, {}) },
      released: false,
    },
    {
      title: "the fresh read answers the released shape",
      overrides: {},
      released: true,
    },
  ] as const)(
    "prepares and starts nothing and opens nothing when $title",
    async ({ overrides, released }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        overrides,
      );
      renderPage(harness);
      const github = await githubItem();
      const reads = servicesReads(harness);
      world.released = released;

      fireEvent.click(
        within(github).getByRole("button", { name: CONNECT_ANOTHER }),
      );

      // The press reads the list fresh with GitHub's capability, so a gate
      // that never ran cannot pass for a refusal.
      await waitFor(() =>
        expect(servicesReads(harness)).toBeGreaterThan(reads),
      );
      for (const read of requestsTo(
        harness,
        "GET",
        CONNECTOR_SERVICES_PATH,
      ).slice(reads))
        expect(carriesGithubCapability(read)).toBe(true);
      if (!released) {
        await waitFor(() => expect(wire.capabilityReads()).toBeGreaterThan(0));
        await waitFor(() =>
          expect(topConnect(github)).toHaveProperty("disabled", false),
        );
      }
      expect(wire.prepares()).toEqual([]);
      expect(wire.starts()).toEqual([]);
      expect(runtime.opened).toEqual([]);
      expect(runtime.saved()).toEqual([]);
    },
  );

  it("prepares nothing when the rendered selection version moved before the press", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    world.selectionVersion = MOVED_SELECTION_VERSION;

    fireEvent.click(
      within(github).getByRole("button", { name: CONNECT_ANOTHER }),
    );

    expect(await within(github).findByText(CHANGED_LINE)).toBeTruthy();
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it.each([
    { purpose: "install", part: "events", button: CONNECT_ANOTHER },
    { purpose: "person-link", part: "person", button: "Link my account" },
  ] as const)(
    "prepares and starts one $purpose attempt with its exact selection and the github-connect capability, with one account already connected",
    async ({ purpose, part, button }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        {},
      );
      renderPage(harness);
      const github = await githubItem();
      const requestStart = harness.cloudRequests.length;

      fireEvent.click(within(github).getByRole("button", { name: button }));

      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      expect(runtime.launchPaths).toEqual([LAUNCH_PATH]);
      expect(connectorReturnSteps(harness, requestStart)).toEqual([
        "GET capabilities",
        "POST github/prepare",
        "POST github/start",
      ]);
      const prepared = wire.prepares().at(0);
      const started = wire.starts().at(0);
      expect(prepared?.attemptId).toMatch(ATTEMPT_ID);
      expect(prepared?.body).toEqual({
        attemptId: prepared?.attemptId,
        challenge: verifierShape,
        scheme: "traycer-dev",
        purpose,
        selection: githubSelection(rowOf(world), part),
      });
      expect(started?.body).toEqual({
        attemptId: prepared?.attemptId,
        verifier: verifierShape,
      });
      expect(started?.body.verifier).not.toBe(prepared?.body.challenge);
      // The list read this press began from, the prepare and the start all
      // carry GitHub's capability.
      for (const sent of [
        ...requestsTo(harness, "GET", CONNECTOR_SERVICES_PATH).slice(-1),
        ...requestsTo(harness, "POST", GITHUB_RETURN_PATHS.prepare),
        ...requestsTo(harness, "POST", GITHUB_RETURN_PATHS.start),
      ])
        expect(carriesGithubCapability(sent)).toBe(true);
      expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
      for (const name of ["Refresh", "Copy link", "Cancel"])
        expect(within(github).getByRole("button", { name })).toBeTruthy();
      // No access-token form on any GitHub path.
      expect(screen.queryByLabelText(/token/iu)).toBeNull();
      const [saved] = runtime.saved();
      expect(saved).toMatchObject({
        attemptId: prepared?.attemptId,
        provider: "github",
        phaseId: WIRE_PHASE_ID,
      });
      expect(JSON.stringify(saved)).not.toContain(WIRE_LAUNCH_NONCE);
      expect(JSON.stringify(saved)).not.toContain(GITHUB_AUTHORIZE_URL);
      const verifier = String(started?.body.verifier);
      for (const secret of [
        GITHUB_AUTHORIZE_URL,
        WIRE_LAUNCH_NONCE,
        verifier,
        RECEIPT,
      ])
        expect(leaked(harness)).not.toContain(secret);
    },
  );

  it("starts one attempt for two quick presses of Connect another account", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    const add = within(github).getByRole("button", { name: CONNECT_ANOTHER });

    fireEvent.click(add);
    fireEvent.click(add);

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);
  });

  describe.each([
    { stage: "capabilities" },
    { stage: "prepare" },
    { stage: "start" },
    { stage: "status" },
  ] as const)(
    "a $stage refused with 409 connector_app_update_required",
    ({ stage }) => {
      const refused = () =>
        wireRefusal(409, "connector_app_update_required", null);
      const overrides = (): Partial<ConnectorReturnWireOptions> => {
        switch (stage) {
          case "capabilities":
            return { capabilities: refused };
          case "prepare":
            return { prepare: refused };
          case "start":
            return { start: refused };
          case "status":
            return {
              attempt: (_call, operation) =>
                operation === "status" ? refused() : null,
            };
        }
      };

      it.each([
        { purpose: "install", button: CONNECT_ANOTHER },
        { purpose: "person-link", button: "Link my account" },
      ] as const)(
        "shows only the update line for $purpose",
        async ({ button }) => {
          const world = newWorld([githubAccount(1, {})]);
          const { harness, runtime } = await mountGithubReturns(
            world,
            "editor",
            overrides(),
          );
          renderPage(harness);
          const github = await githubItem();

          fireEvent.click(within(github).getByRole("button", { name: button }));
          if (stage === "status") {
            await waitFor(() =>
              expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
            );
            act(() => {
              refreshConnectorReturns();
            });
          }

          expect(await within(github).findByText(UPDATE_LINE)).toBeTruthy();
          if (stage !== "status") expect(runtime.opened).toEqual([]);
          expect(screen.queryByLabelText(/token/iu)).toBeNull();
        },
      );
    },
  );

  it.each([
    {
      answer: "is lost to the transport",
      start: () => Promise.reject(new Error("The transport did not answer.")),
    },
    {
      answer: "answers a coded internal_error HTTP 503",
      start: () => wireJson(503, { code: "internal_error" }),
    },
    { answer: "answers a bare HTTP 503", start: () => wireJson(503, {}) },
    {
      answer: "answers a fully typed internal_error HTTP 503",
      start: () =>
        wireJson(503, {
          statusCode: 503,
          error: "unavailable",
          code: "internal_error",
        }),
    },
  ])(
    "reads the attempt's status once and sends no second start when the start $answer",
    async ({ start }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        { start },
      );
      renderPage(harness);
      const github = await githubItem();

      fireEvent.click(topConnect(github));

      await waitFor(() =>
        expect(wire.attemptCalls().map((call) => call.operation)).toEqual([
          "status",
          "cancel",
        ]),
      );
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      const attemptId = wire.prepares().at(0)?.attemptId;
      if (attemptId === undefined || attemptId === null)
        throw new Error("No attempt was prepared.");
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toHaveLength(1);
      expect(
        requestsTo(harness, "POST", GITHUB_RETURN_PATHS.status(attemptId)),
      ).toHaveLength(1);
      expect(runtime.opened).toEqual([]);
    },
  );

  it.each([
    {
      title: "an unanswered prepare",
      prepare: () => Promise.reject(new Error("The transport did not answer.")),
    },
    { title: "a bare HTTP 503", prepare: () => wireJson(503, {}) },
    {
      title: "a fully typed internal_error 503",
      prepare: () =>
        wireJson(503, {
          statusCode: 503,
          error: "unavailable",
          code: "internal_error",
        }),
    },
  ])(
    "sends no start and opens nothing after $title on the prepare",
    async ({ prepare }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, wire, runtime } = await mountGithubReturns(
        world,
        "editor",
        { prepare },
      );
      renderPage(harness);
      const github = await githubItem();

      fireEvent.click(topConnect(github));

      await waitFor(() => expect(wire.prepares()).toHaveLength(1));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      act(() => {
        refreshConnectorReturns();
      });
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toEqual([]);
      expect(runtime.opened).toEqual([]);
    },
  );

  it("says the browser could not be opened, keeps the attempt waiting and starts nothing again", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      { launch: "rejects" },
    );
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(topConnect(github));

    expect(
      await within(github).findByText("Couldn't open your browser. Try again."),
    ).toBeTruthy();
    expect(runtime.opened).toEqual([]);
    expect(within(github).getByText(WAITING_LINE)).toBeTruthy();
    expect(
      within(github).getByRole("button", { name: "Copy link" }),
    ).toBeTruthy();
    act(() => {
      refreshConnectorReturns();
    });
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);
  });

  it.each([
    {
      code: "connector_access_denied",
      line: DENIED_LINE,
    },
    { code: "connector_state_expired", line: EXPIRED_LINE },
    { code: "revision_conflict", line: CHANGED_LINE },
  ] as const)(
    "shows the approved line for a refused $code result",
    async ({ code, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(world, "editor", {
        attempt: (call, operation) =>
          operation === "status"
            ? wireEnvelope(
                call,
                { kind: "refused", code, reason: null },
                WIRE_PHASE_ID,
              )
            : null,
      });
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(
        within(github).getByRole("button", { name: CONNECT_ANOTHER }),
      );
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

      act(() => {
        refreshConnectorReturns();
      });

      expect(await within(github).findByText(line)).toBeTruthy();
      expect(within(github).queryByText(WAITING_LINE)).toBeNull();
    },
  );

  it.each([
    {
      title: "a mismatching linked account",
      code: "github_identity_mismatch",
      field: { linkedLogin: "octo-1" },
      line: "You're signed in to GitHub as a different user. Sign in as octo-1 and press Connect again.", // S12
    },
    {
      title: "a non-owner",
      code: "github_owner_required",
      field: { accountLogin: "octo-9" },
      line: "Only an owner of octo-9 on GitHub can connect it here.", // S13
    },
    {
      title: "a mismatch without its login",
      code: "github_identity_mismatch",
      field: {},
      line: FAILED_LINE,
    },
    {
      title: "a non-owner without its account",
      code: "github_owner_required",
      field: {},
      line: "Only an owner of this account on GitHub can connect it here.",
    },
  ] as const)(
    "shows $title with its login from the browser return, or the generic line without it",
    async ({ code, field, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime, wire } = await mountGithubReturns(
        world,
        "editor",
        {
          attempt: (call, operation) =>
            operation === "redeem"
              ? wireEnvelope(
                  call,
                  { kind: "refused", code, reason: null, ...field },
                  WIRE_PHASE_ID,
                )
              : null,
        },
      );
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(topConnect(github));
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      const attemptId = wire.prepares().at(0)?.attemptId;
      if (attemptId === undefined || attemptId === null)
        throw new Error("No attempt was prepared.");

      act(() => {
        deliverConnectorReturn({ attemptId, receipt: RECEIPT });
      });

      expect(await within(github).findByText(line)).toBeTruthy();
    },
  );

  it.each([
    {
      code: "github_identity_mismatch",
      field: { linkedLogin: "octo-7" },
      login: "octo-7",
      line: FAILED_LINE,
    },
    {
      code: "github_owner_required",
      field: { accountLogin: "octo-9" },
      login: "octo-9",
      line: "Only an owner of this account on GitHub can connect it here.",
    },
  ] as const)(
    "never shows a login a status read carries for $code",
    async ({ code, field, login, line }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, runtime } = await mountGithubReturns(world, "editor", {
        attempt: (call, operation) =>
          operation === "status"
            ? wireEnvelope(
                call,
                { kind: "refused", code, reason: null, ...field },
                WIRE_PHASE_ID,
              )
            : null,
      });
      renderPage(harness);
      const github = await githubItem();
      fireEvent.click(topConnect(github));
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

      act(() => {
        refreshConnectorReturns();
      });

      expect(await within(github).findByText(line)).toBeTruthy();
      // The login is one the page never shows otherwise.
      expect(document.body.textContent).not.toContain(login);
    },
  );
});

describe("an account line's Reconnect", () => {
  const offAccount = (n: number) =>
    githubAccount(n, {
      status: "disconnected",
      statusReason: "github_reproving",
    });

  it("opens a suspended account's page on GitHub and starts nothing, also while another write is unanswered", async () => {
    const suspended = githubAccount(1, {
      status: "disconnected",
      statusReason: "github_installation_suspended",
    });
    const requested = githubAccount(2, {
      status: "awaiting_approval",
      statusReason: "github_install_requested",
    });
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld([suspended, requested]),
      "editor",
      {},
    );
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const cancelPath = GITHUB_PATHS.disconnect(requested.linkId);
    harness.cloudResponses.set(`POST ${cancelPath}`, () => held.promise);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(github).getByRole("button", {
        name: "Cancel request for octo-2",
      }),
    );
    await waitFor(() =>
      expect(requestsTo(harness, "POST", cancelPath)).toHaveLength(1),
    );
    expect(topConnect(github)).toHaveProperty("disabled", true);
    const reconnect = within(accountItem(github, "octo-1")).getByRole(
      "button",
      {
        name: "Reconnect",
      },
    );
    expect(reconnect).toHaveProperty("disabled", false);
    fireEvent.click(reconnect);

    expect(openConnectorAuthorization).toHaveBeenCalledExactlyOnceWith(
      suspended.manageUrl,
      "account",
      null,
    );
    held.resolve(json(200, { status: "disconnected" }));
    await settled(harness);
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  const suspendedAccount = githubAccount(1, {
    status: "disconnected",
    statusReason: "github_installation_suspended",
  });

  it("shows a suspension lifted on GitHub once the person returns to the Connectors page", async () => {
    const { harness } = await mountGithubReturns(
      newWorld([suspendedAccount]),
      "editor",
      {},
    );
    renderPage(harness);
    const line = accountItem(await githubItem(), "octo-1");
    const reconnect = { name: "Reconnect" };
    within(line).getByRole("button", reconnect);
    await settled(harness);
    expect(within(line).queryByText("Connected")).toBeNull();

    answerWithAccounts(harness, [githubAccount(1, {})], false);
    fireEvent.focus(window);

    expect(await within(line).findByText("Connected")).toBeTruthy();
    expect(within(line).queryByRole("button", reconnect)).toBeNull();

    await settled(harness);
    fireEvent.focus(window);
    expect(harness.queryClient.isFetching()).toBe(0);
  });

  it.each([
    {
      view: "GitHub's",
      catalogueId: "github",
      others: [],
      expectReady: () => {
        expect(screen.getByText("octo-1", { exact: true })).toBeTruthy();
      },
    },
    {
      view: "Slack's",
      catalogueId: "slack",
      others: [defaultSlackDisconnectedService()],
      expectReady: () => {
        expect(
          screen.getByRole("button", { name: "Continue in browser" }),
        ).toHaveProperty("disabled", false);
      },
    },
  ])(
    "a Connect view reads nothing on return while a GitHub account is suspended: $view view",
    async ({ catalogueId, others, expectReady }) => {
      const { harness } = await mountGithubReturns(
        newWorld([suspendedAccount]),
        "editor",
        {},
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
        json(200, {
          connectors: [githubRow([suspendedAccount], false), ...others],
        }),
      );
      renderServiceVisit(harness, catalogueId);
      await waitFor(expectReady);
      await settled(harness);
      expectReady();

      fireEvent.focus(window);
      expect(harness.queryClient.isFetching()).toBe(0);
    },
  );

  it("shows no spinner on a line whose account turns out suspended while its press is unanswered", async () => {
    const world = newWorld([offAccount(1)]);
    const held = Promise.withResolvers<EnvironmentTransportAnswer>();
    const { harness } = await mountGithubReturns(world, "editor", {
      prepare: () => held.promise,
    });
    renderPage(harness);
    const github = await githubItem();
    const reconnect = within(accountItem(github, "octo-1")).getByRole(
      "button",
      {
        name: "Reconnect",
      },
    );
    fireEvent.click(reconnect);
    await waitFor(() => expect(spinningButtons(github)).toEqual([reconnect]));

    world.accounts = [
      githubAccount(1, {
        status: "disconnected",
        statusReason: "github_installation_suspended",
      }),
    ];
    await act(() =>
      harness.queryClient.invalidateQueries({
        queryKey: connectorServicesEnvironmentKey("env-a"),
      }),
    );

    // Opening GitHub takes no write slot, so only the line is freed.
    await waitFor(() => expect(reconnect).toHaveProperty("disabled", false));
    expect(topConnect(github)).toHaveProperty("disabled", true);
    expect(spinningButtons(github)).toEqual([]);

    held.resolve(json(409, { code: "connector_app_update_required" }));
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
  });

  it.each([
    {
      press: "a line's press",
      sent: "that account's link",
      line: "octo-2",
      linkId: offAccount(2).linkId,
    },
    {
      press: "the top button's press",
      sent: "no link",
      line: null,
      linkId: undefined,
    },
  ])("sends $sent with $press", async ({ line, linkId }) => {
    const accounts = [offAccount(1), offAccount(2)];
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld(accounts),
      "editor",
      {},
    );
    answerWithAccounts(harness, accounts, true);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      line === null
        ? topConnect(github)
        : within(accountItem(github, line)).getByRole("button", {
            name: "Reconnect",
          }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    expect(wire.prepares()).toHaveLength(1);
    const { selection } = wire.prepares()[0].body;
    expect(
      typeof selection === "object" &&
        selection !== null &&
        "githubLinkId" in selection
        ? selection.githubLinkId
        : undefined,
    ).toBe(linkId);
  });

  it("names the pressed line's account when the press is refused", async () => {
    const accounts = [offAccount(1), offAccount(2)];
    const { harness, wire, runtime } = await mountGithubReturns(
      newWorld(accounts),
      "editor",
      {
        attempt: (call, operation) =>
          operation === "redeem"
            ? wireEnvelope(
                call,
                {
                  kind: "refused",
                  reason: null,
                  code: "github_linked_not_owner",
                  linkedLogin: "main-user",
                },
                WIRE_PHASE_ID,
              )
            : null,
      },
    );
    answerWithAccounts(harness, accounts, true);
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(accountItem(github, "octo-2")).getByRole("button", {
        name: "Reconnect",
      }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    comeBack(wire.prepares()[0].attemptId);

    expect(
      await screen.findByText(
        "Your linked GitHub account, @main-user, doesn't own octo-2. An owner can reconnect it, or you can change your linked account in Account settings.",
      ),
    ).toBeTruthy();
  });
});

describe("the person link over the return wire", () => {
  async function pressedLink(world: World, result: unknown, fresh: () => void) {
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) => {
        if (operation !== "status") return null;
        fresh();
        return wireEnvelope(call, result, WIRE_PHASE_ID);
      },
    });
    renderPage(harness);
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", { name: "Link my account" }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    return { harness, github };
  }

  it("believes a link only when the fresh read says linked on a moved selection version", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, github } = await pressedLink(
      world,
      GITHUB_LINKED_RESULT,
      () => {
        world.personLinked = true;
        world.selectionVersion = MOVED_SELECTION_VERSION;
      },
    );

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() =>
      expect(
        within(github).queryByRole("button", { name: "Link my account" }),
      ).toBeNull(),
    );
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
    expect(within(github).queryByText(CHANGED_LINE)).toBeNull();
    expect(within(github).queryByText(FAILED_LINE)).toBeNull();
  });

  it.each([
    {
      title: "linked on the same selection version",
      result: GITHUB_LINKED_RESULT,
      line: CHANGED_LINE,
      fresh: (world: World) => {
        world.personLinked = true;
      },
    },
    {
      title: "unlinked in the viewer's own read",
      result: GITHUB_LINKED_RESULT,
      line: CHANGED_LINE,
      fresh: (world: World) => {
        world.selectionVersion = MOVED_SELECTION_VERSION;
      },
    },
    {
      // A person link never takes a connected result: the attempt is not ready.
      title: "a connected result",
      result: githubConnectedResult(githubAccount(2, {})),
      line: FAILED_LINE,
      fresh: (world: World) => {
        world.personLinked = true;
        world.selectionVersion = MOVED_SELECTION_VERSION;
      },
    },
  ])("does not accept a link for $title", async ({ result, fresh, line }) => {
    const world = newWorld([githubAccount(1, {})]);
    const { github } = await pressedLink(world, result, () => fresh(world));

    act(() => {
      refreshConnectorReturns();
    });

    expect(await within(github).findByText(line)).toBeTruthy();
  });

  it("does not accept a linked result for an install", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) =>
        operation === "status"
          ? wireEnvelope(call, GITHUB_LINKED_RESULT, WIRE_PHASE_ID)
          : null,
    });
    renderPage(harness);
    const github = await githubItem();
    fireEvent.click(
      within(github).getByRole("button", { name: CONNECT_ANOTHER }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    act(() => {
      refreshConnectorReturns();
    });

    expect(await within(github).findByText(FAILED_LINE)).toBeTruthy();
  });

  it("holds Link my account and the other Connect while an attempt waits, so no second attempt starts", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    fireEvent.click(topConnect(github));
    await waitFor(() => expect(runtime.opened).toHaveLength(1));
    const link = within(github).getByRole("button", {
      name: "Link my account",
    });

    expect(link).toHaveProperty("disabled", true);
    expect(topConnect(github)).toHaveProperty("disabled", true);
    fireEvent.click(link);

    expect(wire.prepares()).toHaveLength(1);
    expect(runtime.opened).toHaveLength(1);
    expect(within(github).getByText(WAITING_LINE)).toBeTruthy();
  });
});
