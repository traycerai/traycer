import {
  MOVED_SELECTION_VERSION,
  WAITING_LINE,
  CHANGED_WHILE_CONNECTING_LINE,
  ATTEMPT_ID,
  verifierShape,
  RECEIPT,
  PROVIDERS_WITHOUT_GITHUB,
  newWorld,
  rowOf,
  requestsTo,
  servicesReads,
  troubleItems,
  carriesGithubCapability,
  mountGithubReturns,
  renderPage,
  githubItem,
} from "./environment-connectors-github-test-support";
import { choose } from "./connector-list-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { rereadServices } from "./environment-connectors-plain-row-support";
import {
  CONNECTOR_SERVICES_PATH,
  GITHUB_AUTHORIZE_URL,
  GITHUB_RETURN_PATHS,
  githubAccount,
  githubSelection,
} from "./environment-connectors-support";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  wireJson,
  wireRefusal,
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
});
