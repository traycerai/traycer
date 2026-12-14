import {
  CASES,
  press,
  setup,
  billingBinding,
} from "./sandbox-row-operation-fixture";
import {
  runSandboxVerbViaHttp,
  type SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  SandboxOperationEvidence,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { sandboxOperationFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";

import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";

const PAST = {
  start: "started",
  resume: "resumed",
  stop: "stopped",
  suspend: "was suspended",
  destroy: "was deleted",
} as const;

const CAUSES = [null, "machine", "network", "disk"] as const;
type Cause = (typeof CAUSES)[number];

const FAULT: Record<"machine" | "network" | "disk", readonly [string, string]> =
  {
    machine: [
      "The machine running build-box is unavailable.",
      "The machine running it is unavailable.",
    ],
    network: [
      "The connection to build-box is down.",
      "The connection to it is down.",
    ],
    disk: ["build-box's disk is unavailable.", "Its disk is unavailable."],
  };

function caseOf(verb: SandboxOperationEvidence["verb"]) {
  const found = CASES.find((entry) => entry.verb === verb);
  if (found === undefined) throw new Error(`No case for ${verb}`);
  return found;
}

function withEvidence(
  evidence: SandboxOperationEvidence,
  state: SandboxSummary["state"],
): Partial<SandboxSummary> {
  return {
    state,
    operation: sandboxOperationFixture({
      at: 1,
      fromState: state,
      state,
      evidence,
    }),
  };
}

async function outcome(): Promise<HTMLElement> {
  const row = await screen.findByRole("region", { name: "build-box" });
  return within(row).findByRole("alert");
}

function buttonsOf(alert: HTMLElement): (string | null)[] {
  return within(alert)
    .getAllByRole("button")
    .map((button) => button.textContent);
}

function unprovedText(
  verb: SandboxOperationEvidence["verb"],
  cause: Cause,
): string {
  const question = `We can't confirm whether build-box ${PAST[verb]}`;
  return cause === null
    ? `${question} yet.`
    : `${FAULT[cause][0]} ${question}.`;
}

describe("a row whose operation outcome is not proved", () => {
  it("keeps Destroy on a stuck suspend, with its typed-name confirmation", async () => {
    const { binding, main, answer } = setup(
      caseOf("suspend"),
      withEvidence(
        {
          verb: "suspend",
          result: "unproved",
          cause: "machine",
        },
        "suspending",
      ),
    );
    await outcome();
    await userEvent.click(
      screen.getByRole("button", { name: "Destroy build-box" }),
    );
    const dialog = within(screen.getByRole("dialog"));
    const confirm = dialog.getByRole<HTMLButtonElement>("button", {
      name: "Destroy",
    });
    expect(confirm.disabled).toBe(true);
    await userEvent.type(
      dialog.getByRole("textbox", { name: "Type the name to confirm" }),
      main.displayName,
    );
    await userEvent.click(confirm);
    await waitFor(() =>
      expect(binding.auth.destroySandbox.mock.calls).toEqual([
        [main.id, false],
      ]),
    );
    await act(async () => {
      answer.resolve({
        kind: "network-error",
        detail: "the request never completed (TypeError)",
      });
      await answer.promise;
    });
    // The lost Destroy now stands in for the suspend's outcome, and Check
    // again asks once more.
    expect((await outcome()).textContent).toContain(
      "We can't confirm whether build-box was deleted yet.",
    );
    await userEvent.click(
      within(await outcome()).getByRole("button", { name: "Check again" }),
    );
    await waitFor(() =>
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(2),
    );
  });

  it("withholds only the unproved action from the normal row and menu", async () => {
    setup(
      caseOf("stop"),
      withEvidence({ verb: "stop", result: "unproved", cause: null }, "awake"),
    );
    await outcome();
    const row = within(screen.getByRole("region", { name: "build-box" }));
    expect(row.getByRole("button", { name: "Suspend" })).toBeDefined();
    await userEvent.click(
      row.getByRole("button", { name: "More actions for build-box" }),
    );
    const menu = within(await screen.findByRole("menu"));
    expect(menu.queryByRole("menuitem", { name: "Stop" })).toBeNull();
    expect(menu.getByRole("menuitem", { name: "Rename" })).toBeDefined();
    expect(menu.getByRole("menuitem", { name: "Destroy" })).toBeDefined();
  });

  const unproved = (
    ["start", "resume", "stop", "suspend", "destroy"] as const
  ).flatMap((verb) => CAUSES.map((cause) => ({ verb, cause })));

  it.each(unproved)(
    "says exactly what $verb cannot confirm with cause $cause, with no spinner, time or Retry",
    async ({ verb, cause }) => {
      const testCase = caseOf(verb);
      setup(
        testCase,
        withEvidence({ verb, result: "unproved", cause }, testCase.initial),
      );
      const alert = await outcome();

      expect(alert.textContent).toBe(
        `Cannot confirm yet${unprovedText(verb, cause)}Check againDetails`,
      );
      expect(buttonsOf(alert)).toEqual(["Check again", "Details"]);
      expect(screen.queryByRole("status")).toBeNull();
    },
  );
});

describe("a row whose lifecycle verb failed with proof", () => {
  const failed = (["start", "resume", "stop", "suspend"] as const).flatMap(
    (verb) => CAUSES.map((cause) => ({ verb, cause })),
  );

  it.each(failed)(
    "says $verb failed with cause $cause and offers Retry for that verb only",
    async ({ verb, cause }) => {
      const testCase = caseOf(verb);
      const { binding } = setup(
        testCase,
        withEvidence({ verb, result: "failed", cause }, testCase.initial),
      );
      const alert = await outcome();

      const line = `Couldn't ${verb} build-box`;
      expect(
        alert.textContent.startsWith(
          cause === null ? line : `${line}. ${FAULT[cause][1]}`,
        ),
      ).toBe(true);
      // A proved failure retries; it has nothing left to check, whatever its cause.
      expect(buttonsOf(alert)).toEqual(["Details", "Retry"]);

      await userEvent.click(
        within(alert).getByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
      );
      expect(binding.auth.runSandboxVerb.mock.calls[0]?.[1]).toBe(verb);
      expect(binding.auth.destroySandbox).not.toHaveBeenCalled();
    },
  );

  it.each([
    { verb: "start", state: "destroying", cause: "machine" },
    { verb: "resume", state: "destroyed", cause: "disk" },
  ] as const)(
    "hides Retry for a failed $verb once the sandbox is $state",
    async ({ verb, state, cause }) => {
      const testCase = caseOf(verb);
      setup(testCase, withEvidence({ verb, result: "failed", cause }, state));
      const alert = await outcome();

      expect(buttonsOf(alert)).toEqual(["Details"]);
    },
  );

  it("retries a Resume that rolled back to stopped with Start, and keeps the attempted verb in its words", async () => {
    const { binding } = setup(caseOf("resume"), {
      ...withEvidence(
        { verb: "resume", result: "failed", cause: "machine" },
        "stopped",
      ),
    });
    const alert = await outcome();

    expect(alert.textContent.startsWith("Couldn't resume build-box")).toBe(
      true,
    );
    await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
    );
    expect(binding.auth.runSandboxVerb.mock.calls[0]?.[1]).toBe("start");
  });

  it("offers no Retry for a failed Start on a frozen row, whose own actions offer Resume", async () => {
    const { binding } = setup(caseOf("start"), {
      ...withEvidence(
        { verb: "start", result: "failed", cause: "machine" },
        "stopped",
      ),
      frozen: true,
    });
    const alert = await outcome();

    expect(buttonsOf(alert)).toEqual(["Details"]);
    const region = within(screen.getByRole("region", { name: "build-box" }));
    await userEvent.click(region.getByRole("button", { name: "Resume" }));
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
    );
    expect(binding.auth.runSandboxVerb.mock.calls[0]?.[1]).toBe("resume");
  });
});

describe("a row whose destroy failed with proof", () => {
  it.each(CAUSES)(
    "says deletion isn't confirmed with cause %s and never offers Retry",
    async (cause) => {
      const testCase = caseOf("destroy");
      const { binding } = setup(
        testCase,
        withEvidence({ verb: "destroy", result: "failed", cause }, "awake"),
      );
      const alert = await outcome();

      expect(alert.textContent).toBe(
        `${cause === null ? "" : `${FAULT[cause][0]} `}Deletion isn't confirmed.Check againDetails`,
      );
      expect(buttonsOf(alert)).toEqual(["Check again", "Details"]);

      await userEvent.click(
        within(alert).getByRole("button", { name: "Check again" }),
      );
      await waitFor(() =>
        expect(binding.auth.listSandboxes.mock.calls.length).toBeGreaterThan(1),
      );
      expect(binding.auth.destroySandbox).not.toHaveBeenCalled();
    },
  );
});

describe("the outcome in Details", () => {
  it.each([
    {
      label: "unproved",
      evidence: {
        verb: "resume",
        result: "unproved",
        cause: "network",
      } as const,
      buttons: ["Check again"],
    },
    {
      label: "failed",
      evidence: { verb: "resume", result: "failed", cause: "disk" } as const,
      buttons: ["Retry"],
    },
  ])(
    "opens the real drawer with the $label row's controls except Details",
    async ({ evidence, buttons }) => {
      const testCase = caseOf("resume");
      setup(testCase, withEvidence(evidence, testCase.initial));
      const alert = await outcome();

      await userEvent.click(
        within(alert).getByRole("button", { name: "Details" }),
      );
      const drawer = await screen.findByRole("dialog");
      const inDrawer = within(drawer).getAllByRole("alert");

      expect(inDrawer).toHaveLength(1);
      expect(buttonsOf(inDrawer[0])).toEqual(buttons);
      expect(inDrawer[0].textContent).toContain(
        alert.textContent.split(/Check again|Details/)[0],
      );
    },
  );
});

describe("Check again and Retry on a lost reply", () => {
  it.each(["start", "resume", "stop", "suspend", "destroy"] as const)(
    "keeps %s unproved while the list shows the source state, asks once more on Check again, and resolves it only on proof",
    async (verb) => {
      const testCase = caseOf(verb);
      const { answer, binding, main } = setup(testCase, null);
      await press(testCase);
      await act(async () => {
        answer.resolve({
          kind: "network-error",
          detail: "the request never completed (TypeError)",
        });
        await answer.promise;
      });
      const alert = await outcome();
      expect(alert.textContent).toBe(
        `Cannot confirm yet${unprovedText(verb, null)}Check againDetails`,
      );
      const sends = () =>
        binding.auth.runSandboxVerb.mock.calls.length +
        binding.auth.destroySandbox.mock.calls.length;
      expect(sends()).toBe(1);

      // Same source state, no evidence: the outcome stays unproved.
      const reads = binding.auth.listSandboxes.mock.calls.length;
      await userEvent.click(
        within(alert).getByRole("button", { name: "Check again" }),
      );
      await waitFor(() =>
        expect(binding.auth.listSandboxes.mock.calls.length).toBeGreaterThan(
          reads,
        ),
      );
      expect((await outcome()).textContent).toContain("Cannot confirm yet");
      // The reply may have reached the server: Check again asks once more.
      await waitFor(() => expect(sends()).toBe(2));

      // The list now shows the state the verb reaches: proof resolves it.
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [{ ...main, state: testCase.reached }] },
      });
      await userEvent.click(
        within(await outcome()).getByRole("button", { name: "Check again" }),
      );
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(sends()).toBe(2);
    },
  );

  it.each(["awake", "destroyed"] as const)(
    "keeps an omitted Destroy unconfirmed in Details when the row itself reads %s, ending it only on deletion",
    async (state) => {
      const testCase = caseOf("destroy");
      const { answer, binding, main } = setup(testCase, null);
      binding.auth.getSandbox.mockResolvedValueOnce({
        kind: "ok",
        sandbox: {
          ...main,
          operation: sandboxOperationFixture({
            at: 1,
            state: testCase.initial,
          }),
        },
      });
      await press(testCase);
      await act(async () => {
        answer.resolve({
          kind: "network-error",
          detail: "the request never completed (TypeError)",
        });
        await answer.promise;
      });
      await userEvent.click(
        within(await outcome()).getByRole("button", { name: "Details" }),
      );
      const drawer = within(await screen.findByRole("dialog"));
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: { sandboxes: [] },
      });
      binding.auth.getSandbox.mockResolvedValueOnce({ kind: "unauthorized" });
      await userEvent.click(
        drawer.getByRole("button", { name: "Check again" }),
      );
      await waitFor(() =>
        expect(binding.auth.getSandbox).toHaveBeenCalledTimes(2),
      );
      expect(drawer.getByText("Cannot confirm yet")).toBeDefined();
      expect(drawer.queryByText(/it was destroyed/)).toBeNull();

      binding.auth.getSandbox.mockResolvedValueOnce({
        kind: "ok",
        sandbox: {
          ...main,
          state,
          operation: sandboxOperationFixture({
            at: state === "destroyed" ? 2 : 1,
            state,
          }),
        },
      });
      await userEvent.click(
        drawer.getByRole("button", { name: "Check again" }),
      );
      if (state === "destroyed") {
        await drawer.findByText(/it was destroyed/);
      } else {
        // A lost Destroy may still be running: an awake row does not end it.
        await waitFor(() =>
          expect(binding.auth.getSandbox).toHaveBeenCalledTimes(3),
        );
        expect(drawer.getByText("Cannot confirm yet")).toBeDefined();
        expect(drawer.queryByText(/it was destroyed/)).toBeNull();
      }
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps a Retry unconfirmed when the read before it fails and its reply is lost", async () => {
    const { answer, binding, main } = setup(
      caseOf("resume"),
      withEvidence(
        { verb: "resume", result: "failed", cause: "network" },
        "suspended",
      ),
    );
    binding.auth.getSandbox.mockResolvedValueOnce({ kind: "unauthorized" });
    await userEvent.click(
      within(await outcome()).getByRole("button", { name: "Retry" }),
    );
    const next = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValue(next.promise);
    await act(async () => {
      answer.resolve({
        kind: "network-error",
        detail: "the request never completed (TypeError)",
      });
      await answer.promise;
    });
    expect(buttonsOf(await outcome())).toEqual(["Check again", "Details"]);
    await act(async () => {
      next.resolve({ kind: "ok", response: { sandboxes: [main] } });
      await next.promise;
    });
    expect(buttonsOf(await outcome())).toEqual(["Check again", "Details"]);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it.each(["pending", "moving"] as const)(
    "joins a %s Resume from Open terminal without sending it again",
    async (phase) => {
      const { binding, main, client, answer } = setup(
        caseOf("resume"),
        withEvidence(
          { verb: "resume", result: "failed", cause: "network" },
          "suspended",
        ),
      );
      await userEvent.click(
        within(await outcome()).getByRole("button", { name: "Retry" }),
      );
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1),
      );
      const moving = () =>
        answer.resolve({ kind: "ok", settled: false, state: "resuming" });
      const inFlight = Promise.withResolvers<SandboxListFetchResult>();
      if (phase === "moving") {
        binding.auth.listSandboxes.mockReturnValueOnce(inFlight.promise);
        moving();
        await waitFor(() => expect(client.isMutating()).toBe(0));
      }
      vi.useFakeTimers();
      const controller = new AbortController();
      try {
        const wake = startSandboxWake(
          { client, signal: controller.signal },
          billingBinding,
          main.hostId,
          "open-terminal",
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
        binding.auth.listSandboxes.mockResolvedValue({
          kind: "ok",
          response: {
            sandboxes: [{ ...main, state: "awake", operation: null }],
          },
        });
        await act(async () => {
          if (phase === "pending") moving();
          await vi.advanceTimersByTimeAsync(2000);
        });
        await expect(wake).resolves.toEqual({ kind: "awake" });
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
      } finally {
        controller.abort();
        vi.useRealTimers();
        await act(async () => {
          inFlight.resolve({ kind: "ok", response: { sandboxes: [main] } });
          await inFlight.promise;
        });
      }
    },
  );

  it.each([true, false])(
    "withholds Resume through an accepted retry (settled %s) until a read sent after the reply",
    async (settled) => {
      const { binding, main, client, answer } = setup(caseOf("resume"), {
        operation: sandboxOperationFixture({
          at: Date.now() + 30_000,
          state: "suspended",
          evidence: { verb: "resume", result: "failed", cause: "network" },
        }),
      });
      const retry = within(await outcome()).getByRole("button", {
        name: "Retry",
      });
      const next = Promise.withResolvers<SandboxListFetchResult>();
      await userEvent.click(retry);
      await act(async () => {
        await client.refetchQueries({ type: "active" });
      });
      const reads = binding.auth.listSandboxes.mock.calls.length;
      binding.auth.listSandboxes.mockReturnValue(next.promise);
      const row = within(screen.getByRole("region", { name: "build-box" }));
      expect(row.queryByRole("alert")).toBeNull();
      expect(row.getByRole("status").textContent).toBe("Resuming · pending");
      await act(async () => {
        answer.resolve({
          kind: "ok",
          settled,
          state: settled ? "awake" : "resuming",
        });
        await answer.promise;
      });
      await waitFor(() => {
        expect(client.isMutating()).toBe(0);
        expect(binding.auth.listSandboxes.mock.calls.length).toBeGreaterThan(
          reads,
        );
      });
      expect(row.queryByRole("alert")).toBeNull();
      expect(
        row.queryByRole("button", { name: /^(Retry|Resume)$/ }),
      ).toBeNull();
      expect(row.getByRole("status").textContent).toBe("Resuming · pending");
      expect(
        binding.auth.runSandboxVerb.mock.calls.map((call) => call[1]),
      ).toEqual(["resume"]);
      await act(async () => {
        next.resolve({
          kind: "ok",
          response: {
            sandboxes: [{ ...main, state: "awake", operation: null }],
          },
        });
        await next.promise;
      });
      expect(await row.findByRole("button", { name: "Suspend" })).toBeDefined();
      expect(row.queryByRole("alert")).toBeNull();
    },
  );

  it.each([502, 503, 504])(
    "treats an untyped HTTP %s after Start as an unanswered request",
    async (status) => {
      const testCase = caseOf("start");
      const { binding } = setup(testCase, null);
      await screen.findByRole("region", { name: "build-box" });
      const gateway = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(() =>
          Promise.resolve(new Response(null, { status })),
        );
      try {
        binding.auth.runSandboxVerb.mockImplementationOnce((...args) =>
          runSandboxVerbViaHttp("https://sandbox.invalid", "", null, ...args),
        );
        const row = within(await press(testCase));
        const alert = await outcome();
        expect(alert.textContent).toContain(
          "Cannot confirm yetWe can't confirm whether build-box started yet.",
        );
        expect(
          row.queryByRole("button", { name: /^(Retry|Start)$/ }),
        ).toBeNull();
        expect(gateway).toHaveBeenCalledWith(
          "https://sandbox.invalid/api/sandboxes/sbx-build/start",
          expect.objectContaining({ method: "POST" }),
        );
      } finally {
        gateway.mockRestore();
      }
    },
  );

  it.each(["cached", "fresh"] as const)(
    "asks Start once more when the %s source operation is still current after a lost reply",
    async (baseline) => {
      const testCase = caseOf("start");
      const operation = sandboxOperationFixture({ at: 10, state: "stopped" });
      const { binding, main, answer, client } = setup(
        testCase,
        baseline === "cached" ? { operation } : null,
      );
      binding.auth.getSandbox.mockResolvedValue(
        baseline === "cached"
          ? { kind: "unauthorized" }
          : {
              kind: "ok",
              sandbox: { ...main, operation },
            },
      );
      const row = within(await press(testCase));
      binding.auth.listSandboxes.mockResolvedValueOnce({
        kind: "ok",
        response: { sandboxes: [{ ...main, operation }] },
      });
      await act(async () => {
        await client.refetchQueries({ type: "active" });
        binding.auth.listSandboxes.mockResolvedValue({
          kind: "ok",
          response: { sandboxes: [{ ...main, operation: null }] },
        });
        answer.resolve({
          kind: "network-error",
          detail: "the request never completed (TypeError)",
        });
        await answer.promise;
      });
      const check = within(await outcome()).getByRole("button", {
        name: "Check again",
      });
      binding.auth.listSandboxes.mockResolvedValue({
        kind: "ok",
        response: {
          sandboxes: [
            {
              ...main,
              operation,
            },
          ],
        },
      });
      await userEvent.click(check);
      await waitFor(() =>
        expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
      );
      expect(binding.auth.runSandboxVerb.mock.calls[1]?.[1]).toBe("start");
      expect(
        within(await outcome()).getByText("Cannot confirm yet"),
      ).toBeDefined();
      expect(row.queryByRole("button", { name: "Start" })).toBeNull();
    },
  );

  /** Retry on a failed Resume whose reply is lost, then a fresh read shows
   * the row unchanged with that older failure. */
  async function lostRetryOnUnchangedRow(detail: string) {
    const testCase = caseOf("resume");
    const { binding, main, answer, client } = setup(testCase, null);
    const operation = sandboxOperationFixture({
      at: Date.now() + 30_000,
      state: "suspended",
      evidence: { verb: "resume", result: "failed", cause: "machine" },
    });
    binding.auth.getSandbox.mockResolvedValue({
      kind: "ok",
      sandbox: { ...main, operation },
    });
    await press(testCase);
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, operation }] },
    });
    await act(async () => {
      await client.refetchQueries({ type: "active" });
      answer.resolve({ kind: "network-error", detail });
      await answer.promise;
    });
    await outcome();
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [{ ...main, displayName: "renamed", operation }],
      },
    });
    await act(async () => {
      await client.refetchQueries({ type: "active" });
    });
    const row = within(await screen.findByRole("region", { name: "renamed" }));
    return { binding, main, client, operation, row };
  }

  it.each([
    "the request never completed (TypeError)",
    "the request never completed (AbortError)",
  ])(
    "keeps a lost Retry unconfirmed on an unchanged row: %s",
    async (detail) => {
      const { binding, row } = await lostRetryOnUnchangedRow(detail);
      expect(row.getByText("Cannot confirm yet")).toBeDefined();
      expect(row.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
    },
  );

  it("reads first on Check again, asks once more for a press still held, then only reads", async () => {
    const { binding, main, client, operation, row } =
      await lostRetryOnUnchangedRow("the request never completed (AbortError)");
    const reads = binding.auth.listSandboxes.mock.calls.length;
    const check = row.getByRole("button", { name: "Check again" });
    await userEvent.click(check);
    await userEvent.click(check);
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
    expect(binding.auth.runSandboxVerb.mock.calls[1]?.[1]).toBe("resume");
    expect(binding.auth.listSandboxes.mock.calls.length).toBeGreaterThan(reads);
    await userEvent.click(row.getByRole("button", { name: "Check again" }));
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
    expect(row.getByText("Cannot confirm yet")).toBeDefined();
    expect(row.queryByRole("button", { name: "Retry" })).toBeNull();

    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          {
            ...main,
            displayName: "renamed",
            state: "awake",
            operation: {
              ...operation,
              at: operation.at + 1,
              fromState: "suspended",
              state: "awake",
              evidence: null,
            },
          },
        ],
      },
    });
    await act(async () => {
      await client.refetchQueries({ type: "active" });
    });
    await waitFor(() =>
      expect(row.queryByText("Cannot confirm yet")).toBeNull(),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
  });

  it("waits for a read sent after Check again before repeating a lost Stop", async () => {
    const testCase = caseOf("stop");
    const { binding, main, answer, client } = setup(testCase, null);
    await press(testCase);
    const poll = Promise.withResolvers<SandboxListFetchResult>();
    binding.auth.listSandboxes.mockReturnValueOnce(poll.promise);
    const polling = client.refetchQueries({ type: "active" });
    await act(async () => {
      answer.resolve({ kind: "network-error", detail: "offline" });
      await answer.promise;
    });
    const check = within(await outcome()).getByRole("button", {
      name: "Check again",
    });
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [{ ...main, state: "stopped" }] },
    });
    await userEvent.click(check);
    await act(async () => {
      poll.resolve({ kind: "ok", response: { sandboxes: [main] } });
      await polling;
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(1);
  });

  it("asks once more only once when the repeat is refused", async () => {
    const { binding, row } = await lostRetryOnUnchangedRow(
      "the request never completed (AbortError)",
    );
    binding.auth.runSandboxVerb.mockResolvedValueOnce(
      refusal(409, "sandbox_busy"),
    );
    await userEvent.click(row.getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
    await userEvent.click(
      await row.findByRole("button", { name: "Check again" }),
    );
    expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2);
  });

  it("re-sends a timed-out Destroy once from Check again and keeps it unconfirmed", async () => {
    const testCase = caseOf("destroy");
    const { binding, answer } = setup(testCase, null);
    await press(testCase);
    await act(async () => {
      answer.resolve({
        kind: "network-error",
        detail: "the request never completed (AbortError)",
      });
      await answer.promise;
    });
    await userEvent.click(
      within(await outcome()).getByRole("button", { name: "Check again" }),
    );
    await waitFor(() =>
      expect(binding.auth.destroySandbox).toHaveBeenCalledTimes(2),
    );
    expect(
      within(await outcome()).getByText("Cannot confirm yet"),
    ).toBeDefined();
    expect(
      within(await outcome()).queryByRole("button", { name: "Retry" }),
    ).toBeNull();
  });

  it("turns a lost reply into a proved failure when the list reports one, and Retry re-sends only that verb", async () => {
    const testCase = caseOf("suspend");
    const { answer, binding, main } = setup(testCase, null);
    await press(testCase);
    await act(async () => {
      answer.resolve({
        kind: "network-error",
        detail: "the request never completed (TypeError)",
      });
      await answer.promise;
    });
    binding.auth.listSandboxes.mockResolvedValue({
      kind: "ok",
      response: {
        sandboxes: [
          {
            ...main,
            operation: sandboxOperationFixture({
              at: 2,
              state: "awake",
              evidence: { verb: "suspend", result: "failed", cause: null },
            }),
          },
        ],
      },
    });
    await userEvent.click(
      within(await outcome()).getByRole("button", { name: "Check again" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn't suspend build-box",
      ),
    );
    expect(buttonsOf(screen.getByRole("alert"))).toEqual(["Details", "Retry"]);

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(binding.auth.runSandboxVerb).toHaveBeenCalledTimes(2),
    );
    expect(binding.auth.runSandboxVerb.mock.calls[1]?.[1]).toBe("suspend");
  });
});

describe("a row with no operation evidence", () => {
  it("shows no outcome and keeps its ordinary actions", async () => {
    setup(caseOf("suspend"), null);
    const row = await screen.findByRole("region", { name: "build-box" });

    expect(within(row).queryByRole("alert")).toBeNull();
    expect(within(row).getByRole("button", { name: "Suspend" })).toBeTruthy();
  });
});
