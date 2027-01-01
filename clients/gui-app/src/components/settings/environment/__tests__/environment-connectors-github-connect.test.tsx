import {
  MOVED_SELECTION_VERSION,
  WAITING_LINE,
  UNKNOWN_FAILURE_LINE,
  CHANGED_WHILE_CONNECTING_LINE,
  OTHER_USER_LINE,
  UPDATE_LINE,
  DENIED_LINE,
  EXPIRED_LINE,
  CONNECT_ANOTHER,
  ATTEMPT_ID,
  verifierShape,
  RECEIPT,
  PROVIDERS_WITHOUT_GITHUB,
  newWorld,
  json,
  rowOf,
  requestsTo,
  servicesReads,
  githubHeld,
  pressConnect,
  troubleItems,
  accountItem,
  answerWithAccounts,
  comeBack,
  carriesGithubCapability,
  mountGithubReturns,
  renderPage,
  renderServiceVisit,
  githubItem,
  spinningButtons,
  spinners,
} from "./environment-connectors-github-test-support";
import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import { choose, offeredBy, standingOf } from "./connector-list-test-support";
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
  rereadServices,
  settled,
} from "./environment-connectors-plain-row-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_AUTHORIZE_URL,
  GITHUB_LINKED_RESULT,
  GITHUB_PATHS,
  GITHUB_RETURN_PATHS,
  githubAccount,
  githubRow,
  githubSelection,
  pageReadsUnderWay,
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

      choose(github, "Use another account");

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
        await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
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

    choose(github, "Use another account");

    expect(
      await within(github).findByText(CHANGED_WHILE_CONNECTING_LINE),
    ).toBeTruthy();
    expect(wire.prepares()).toEqual([]);
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
  });

  it("prepares and starts one attempt with its exact selection and the github-connect capability, with one account already connected", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    const requestStart = harness.cloudRequests.length;

    choose(github, "Use another account");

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
      purpose: "install",
      selection: githubSelection(rowOf(world)),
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
    expect(within(github).getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      within(github).queryByRole("button", { name: "Refresh" }),
    ).toBeNull();
    expect(troubleItems(github).map((item) => item.textContent)).toContain(
      "Copy link",
    );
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
  });

  it("starts one attempt for two quick presses of Use another account", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    fireEvent.keyDown(
      within(github).getByRole("button", { name: "More for GitHub" }),
      { key: "Enter" },
    );
    const add = screen.getByRole("menuitem", { name: "Use another account" });

    fireEvent.click(add);
    fireEvent.click(add);

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);

    // Rereading the account already there cannot finish adding another one.
    await rereadServices(harness);
    expect(runtime.saved()).toHaveLength(1);
    expect(within(await githubItem()).getByText(WAITING_LINE)).toBeTruthy();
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

      it("shows only the update line", async () => {
        const world = newWorld([githubAccount(1, {})]);
        const { harness, runtime } = await mountGithubReturns(
          world,
          "editor",
          overrides(),
        );
        renderPage(harness);
        const github = await githubItem();

        choose(github, "Use another account");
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
      });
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

      pressConnect(github);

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

      pressConnect(github);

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

    pressConnect(github);

    expect(
      await within(github).findByText("Couldn't open your browser"),
    ).toBeTruthy();
    expect(runtime.opened).toEqual([]);
    // The attempt stays open: it can still be copied, retried or cancelled.
    for (const name of ["Copy link", "Try again", "Cancel"])
      expect(within(github).getByRole("button", { name })).toBeTruthy();
    act(() => {
      refreshConnectorReturns();
    });
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toHaveLength(1);
  });

  it("says the browser needs a click when the browser blocks the tab, and keeps Copy link", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness } = await mountGithubReturns(world, "editor", {
      launch: () => Promise.reject(new LinkNeedsClickError()),
    });
    renderPage(harness);
    const github = await githubItem();

    pressConnect(github);

    expect(
      await within(github).findByText(
        "Your browser needs a click to open this. Copy the link instead.",
      ),
    ).toBeTruthy();
    expect(
      within(github).getByRole("button", { name: "Copy link" }),
    ).toBeTruthy();
  });

  it("clears an initial admission conflict after the fresh list shows the first GitHub account", async () => {
    const world = newWorld([]);
    const { harness, wire } = await mountGithubReturns(world, "editor", {});
    renderPage(harness);
    const github = await githubItem();
    const reads = servicesReads(harness);

    // Someone else connects after render, before the press reads the list.
    world.accounts = [githubAccount(2, {})];
    world.selectionVersion = MOVED_SELECTION_VERSION;
    pressConnect(github);

    await waitFor(() =>
      expect(servicesReads(harness)).toBeGreaterThan(reads + 1),
    );
    await waitFor(async () => {
      const current = await githubItem();
      expect(accountItem(current, "octo-2")).toBeTruthy();
      expect(
        within(current).queryByText(CHANGED_WHILE_CONNECTING_LINE),
      ).toBeNull();
    });
    expect(wire.prepares()).toEqual([]);
  });

  it.each([
    {
      code: "connector_access_denied",
      line: DENIED_LINE,
    },
    { code: "connector_state_expired", line: EXPIRED_LINE },
    { code: "revision_conflict", line: CHANGED_WHILE_CONNECTING_LINE },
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
      choose(github, "Use another account");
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
      line: "Sign in to GitHub as octo-1",
    },
    {
      title: "a non-owner",
      code: "github_owner_required",
      field: { accountLogin: "octo-9" },
      line: "Only an owner of octo-9 can connect it",
    },
    {
      title: "a mismatch without its login",
      code: "github_identity_mismatch",
      field: {},
      line: OTHER_USER_LINE,
    },
    {
      title: "a non-owner without its account",
      code: "github_owner_required",
      field: {},
      line: "Only an owner can connect it",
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
      pressConnect(github);
      await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
      const attemptId = wire.prepares().at(0)?.attemptId;
      if (attemptId === undefined || attemptId === null)
        throw new Error("No attempt was prepared.");

      act(() => {
        deliverConnectorReturn({ attemptId, receipt: RECEIPT });
      });

      await waitFor(() => expect(standingOf(github)).toBe(line));
    },
  );

  it.each([
    {
      code: "github_identity_mismatch",
      field: { linkedLogin: "octo-7" },
      login: "octo-7",
      line: OTHER_USER_LINE,
    },
    {
      code: "github_owner_required",
      field: { accountLogin: "octo-9" },
      login: "octo-9",
      line: "Only an owner can connect it",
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
      pressConnect(github);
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

    choose(accountItem(github, "octo-2"), "Stop waiting");
    await waitFor(() =>
      expect(requestsTo(harness, "POST", cancelPath)).toHaveLength(1),
    );
    expect(githubHeld(github)).toBe(true);
    const unsuspend = within(accountItem(github, "octo-1")).getByRole(
      "button",
      {
        name: "Unsuspend on GitHub",
      },
    );
    expect(unsuspend).toHaveProperty("disabled", false);
    fireEvent.click(unsuspend);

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
    const github = await githubItem();
    const line = accountItem(github, "octo-1");
    const unsuspend = { name: "Unsuspend on GitHub" };
    await settled(harness);
    fireEvent.click(within(line).getByRole("button", unsuspend));
    expect(within(line).getByRole("status").textContent).toBe(
      "Suspended on GitHub",
    );

    answerWithAccounts(harness, [githubAccount(1, {})], false);
    fireEvent.focus(window);

    await waitFor(() =>
      expect(
        github.querySelector('[data-connector-status="GitHub"]')?.textContent,
      ).toBe("Connected"),
    );
    expect(within(github).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(github).queryByRole("button", unsuspend)).toBeNull();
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
      expect(pageReadsUnderWay(harness)).toBe(0);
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
        name: "Reconnect octo-1",
      },
    );
    fireEvent.click(reconnect);
    // The attempt it opens shows its progress on GitHub's line, not on a button.
    await waitFor(() => expect(spinners(github)).toHaveLength(1));
    expect(spinningButtons(github)).toEqual([]);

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
    await waitFor(() =>
      expect(
        within(accountItem(github, "octo-1")).getByRole("button", {
          name: "Unsuspend on GitHub",
        }),
      ).toHaveProperty("disabled", false),
    );
    // The attempt still holds GitHub's own actions.
    expect(
      within(github).queryByRole("button", { name: CONNECT_ANOTHER }),
    ).toBeNull();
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
    renderPage(harness);
    const github = await githubItem();

    if (line === null) pressConnect(github);
    else choose(accountItem(github, line), `Reconnect ${line}`);
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    expect(wire.prepares()).toHaveLength(1);
    expect(wire.prepares()[0].body.selection).toHaveProperty(
      "github",
      linkId === undefined ? { trip: "connect" } : { trip: "connect", linkId },
    );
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
    renderPage(harness);
    const github = await githubItem();

    fireEvent.click(
      within(accountItem(github, "octo-2")).getByRole("button", {
        name: "Reconnect octo-2",
      }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    comeBack(wire.prepares()[0].attemptId);

    await waitFor(() =>
      expect(standingOf(github)).toBe(
        "Your linked GitHub account, @main-user, doesn't own octo-2. An owner can reconnect it, or you can change your linked account in Account settings.",
      ),
    );
  });
});

describe("what else a GitHub Connect may answer", () => {
  it("fails the row on a linked answer, which only Try again and Dismiss follow", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) =>
        operation === "status"
          ? wireEnvelope(call, GITHUB_LINKED_RESULT, WIRE_PHASE_ID)
          : null,
    });
    renderPage(harness);
    const github = await githubItem();
    choose(github, "Use another account");
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));

    act(() => {
      refreshConnectorReturns();
    });

    expect(await within(github).findByText(UNKNOWN_FAILURE_LINE)).toBeTruthy();
    expect(offeredBy(github)).toEqual(["Try again", "Dismiss"]);
  });

  it("takes GitHub's button away while an attempt waits, so no second attempt starts", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, wire, runtime } = await mountGithubReturns(
      world,
      "editor",
      {},
    );
    renderPage(harness);
    const github = await githubItem();
    pressConnect(github);
    await waitFor(() => expect(runtime.opened).toHaveLength(1));

    expect(
      within(github).queryByRole("button", { name: CONNECT_ANOTHER }),
    ).toBeNull();
    expect(wire.prepares()).toHaveLength(1);
    expect(runtime.opened).toHaveLength(1);
    expect(within(github).getByText(WAITING_LINE)).toBeTruthy();
  });
});
