import {
  MOVED_SELECTION_VERSION,
  WAITING_LINE,
  UNKNOWN_FAILURE_LINE,
  CHANGED_WHILE_CONNECTING_LINE,
  OTHER_USER_LINE,
  DENIED_LINE,
  EXPIRED_LINE,
  CONNECT_ANOTHER,
  RECEIPT,
  newWorld,
  servicesReads,
  pressConnect,
  accountItem,
  mountGithubReturns,
  renderPage,
  githubItem,
} from "./environment-connectors-github-test-support";
import { choose, offeredBy, standingOf } from "./connector-list-test-support";
import { act, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  deliverConnectorReturn,
  refreshConnectorReturns,
} from "@/components/settings/environment/connector-return-broker";
import {
  GITHUB_LINKED_RESULT,
  githubAccount,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
} from "./connector-return-runtime-test-support";

describe("GitHub Connect over the return wire", () => {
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
