import {
  UPDATE_LINE,
  newWorld,
  requestsTo,
  pressConnect,
  mountGithubReturns,
  renderPage,
  githubItem,
} from "./environment-connectors-github-test-support";
import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import { choose } from "./connector-list-test-support";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import {
  GITHUB_RETURN_PATHS,
  githubAccount,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  wireJson,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

describe("GitHub Connect over the return wire", () => {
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
});
