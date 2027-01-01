vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    message: vi.fn(),
  },
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => null,
  useNavigate: () => vi.fn(),
}));

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TraycerRemovalCheck,
  TraycerUninstallResult,
} from "@traycer-clients/shared/platform/runner-host";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { HostRemovalHarness } from "@/components/settings/host-scope/__tests__/host-removal-harness";
import { buildOverviewManagement } from "@/components/settings/panels/__tests__/host-overview-test-support";
import { terminalSessionFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";

const STOPPED: TraycerRemovalCheck = { kind: "stopped" };
const IDLE: Extract<TraycerRemovalCheck, { kind: "running" }> = {
  kind: "running",
  hostId: "host-local",
  sessions: { agents: [], terminals: [] },
  shells: 0,
  busy: false,
};
const TERMINAL_OPEN: TraycerRemovalCheck = {
  ...IDLE,
  sessions: {
    agents: [],
    terminals: [terminalSessionFixture({ name: "npm run dev" })],
  },
};
const REFRESH_MS = 5_000;

const checkTraycerRemoval = vi.fn<() => Promise<TraycerRemovalCheck>>();
const uninstallTraycer = vi.fn<() => Promise<TraycerUninstallResult>>();
const openExternalLink = vi.fn<(url: string) => Promise<void>>();

beforeEach(() => {
  vi.useFakeTimers();
  checkTraycerRemoval.mockReset();
  uninstallTraycer.mockReset();
  openExternalLink.mockReset();
  openExternalLink.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Runs what is due within `ms`, and what it renders. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Long enough for an answer to land and draw, far short of a refresh. */
function settle(): Promise<void> {
  return advance(10);
}

async function openDialog(): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunnerHostProvider
        runnerHost={createFakeRunnerHost({
          hostManagement: buildOverviewManagement({
            checkTraycerRemoval,
            uninstallTraycer,
          }),
          openExternalLink,
        })}
      >
        <HostRemovalHarness
          scope={hostScopeFixture({
            host: hostScopeOptionFixture({
              hostId: "host-local",
              name: "Local Host",
              isLocalMachine: true,
            }),
            status: "ready",
            client: null,
          })}
        />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByTestId("settings-remove-traycer"));
  await settle();
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", {
    name: "Remove Traycer from this computer?",
  });
}

function removeAction(): HTMLButtonElement {
  return screen.getByTestId<HTMLButtonElement>("confirm-action");
}

describe("what the removal check allows", () => {
  it.each([
    { state: "a stopped host", answer: STOPPED },
    { state: "a running host with nothing on it", answer: IDLE },
  ])(
    "waits for the first answer, then allows removal over $state",
    async ({ answer }) => {
      const first = Promise.withResolvers<TraycerRemovalCheck>();
      checkTraycerRemoval.mockReturnValue(first.promise);
      await openDialog();

      expect(removeAction().disabled).toBe(true);

      first.resolve(answer);
      await settle();
      expect(removeAction().disabled).toBe(false);
      expect(dialog().textContent).not.toContain("Running sessions");
    },
  );

  it("names the one open terminal and says to close it", async () => {
    checkTraycerRemoval.mockResolvedValue(TERMINAL_OPEN);
    await openDialog();

    const text = dialog().textContent;
    expect(text).toContain("Running sessions");
    expect(text).toContain("1 terminal");
    expect(text).toContain("Finish work and close terminals first.");
    expect(screen.getByTestId("known-host-sessions").textContent).toBe(
      "npm run dev",
    );
    expect(removeAction().disabled).toBe(true);
  });

  it("says work is in progress when the host is busy with nothing it can count", async () => {
    checkTraycerRemoval.mockResolvedValue({ ...IDLE, busy: true });
    await openDialog();

    expect(dialog().textContent).toContain("Work in progress");
    expect(screen.queryByTestId("known-host-sessions")).toBeNull();
    expect(removeAction().disabled).toBe(true);
  });

  it.each([
    {
      state: "an unknown answer",
      ask: () => Promise.resolve<TraycerRemovalCheck>({ kind: "unknown" }),
      message: "Couldn't check running sessions",
    },
    {
      state: "a check that failed",
      ask: () =>
        Promise.reject<TraycerRemovalCheck>(new Error("the CLI did not start")),
      message: "Couldn't check running sessions",
    },
    {
      state: "a host too old to answer",
      ask: () => Promise.resolve<TraycerRemovalCheck>({ kind: "older" }),
      message: "Stop the host before removing Traycer",
    },
  ])(
    "keeps removal off after $state, and Try again only asks again",
    async ({ ask, message }) => {
      checkTraycerRemoval.mockImplementationOnce(ask);
      checkTraycerRemoval.mockResolvedValue(STOPPED);
      await openDialog();

      expect(dialog().textContent).toContain(message);
      expect(screen.getByRole("button", { name: "Removal help" })).toBeTruthy();
      expect(removeAction().disabled).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await settle();
      expect(checkTraycerRemoval).toHaveBeenCalledTimes(2);
      expect(uninstallTraycer).not.toHaveBeenCalled();
      expect(dialog().textContent).not.toContain(message);
      expect(removeAction().disabled).toBe(false);
    },
  );

  it("offers Removal help from the second blocked answer on, and opens the guide", async () => {
    checkTraycerRemoval.mockResolvedValue(TERMINAL_OPEN);
    await openDialog();
    expect(screen.queryByRole("button", { name: "Removal help" })).toBeNull();

    await advance(REFRESH_MS);
    expect(checkTraycerRemoval).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Removal help" }));
    await settle();

    expect(openExternalLink).toHaveBeenCalledExactlyOnceWith(
      "https://docs.traycer.ai/install#removal-help",
    );
  });

  it("keeps an allowed removal on while a routine refresh is in flight", async () => {
    checkTraycerRemoval.mockResolvedValueOnce(STOPPED);
    checkTraycerRemoval.mockReturnValue(new Promise(() => undefined));
    await openDialog();

    await advance(REFRESH_MS);
    expect(checkTraycerRemoval).toHaveBeenCalledTimes(2);
    expect(removeAction().disabled).toBe(false);
  });
});

describe("after a removal attempt", () => {
  it.each([
    {
      result: "was declined",
      settleAttempt: (attempt: PromiseWithResolvers<TraycerUninstallResult>) =>
        attempt.resolve({
          kind: "declined",
          message: "Finish work and close terminals first.",
        }),
    },
    {
      result: "failed",
      settleAttempt: (attempt: PromiseWithResolvers<TraycerUninstallResult>) =>
        attempt.reject(new Error("boom")),
    },
  ])(
    "stays open when it $result, and allows another only on a newer answer",
    async ({ settleAttempt }) => {
      const attempt = Promise.withResolvers<TraycerUninstallResult>();
      const newer = Promise.withResolvers<TraycerRemovalCheck>();
      checkTraycerRemoval.mockResolvedValueOnce(STOPPED);
      checkTraycerRemoval.mockReturnValue(newer.promise);
      uninstallTraycer.mockReturnValue(attempt.promise);
      await openDialog();

      fireEvent.click(removeAction());
      await advance(REFRESH_MS);
      expect(uninstallTraycer).toHaveBeenCalledOnce();
      expect(checkTraycerRemoval).toHaveBeenCalledOnce();

      settleAttempt(attempt);
      await settle();
      expect(dialog()).toBeTruthy();
      expect(checkTraycerRemoval.mock.calls.length).toBeGreaterThan(1);
      expect(removeAction().disabled).toBe(true);

      newer.resolve(STOPPED);
      await settle();
      expect(removeAction().disabled).toBe(false);
    },
  );

  it("ignores an answer that was asked for before the attempt and lands during it", async () => {
    const attempt = Promise.withResolvers<TraycerUninstallResult>();
    const earlier = Promise.withResolvers<TraycerRemovalCheck>();
    checkTraycerRemoval.mockResolvedValueOnce(STOPPED);
    checkTraycerRemoval.mockReturnValueOnce(earlier.promise);
    checkTraycerRemoval.mockReturnValue(new Promise(() => undefined));
    uninstallTraycer.mockReturnValue(attempt.promise);
    await openDialog();
    await advance(REFRESH_MS);
    expect(checkTraycerRemoval).toHaveBeenCalledTimes(2);

    fireEvent.click(removeAction());
    await settle();
    earlier.resolve(STOPPED);
    await settle();
    attempt.resolve({
      kind: "declined",
      message: "Finish work and close terminals first.",
    });
    await settle();

    expect(checkTraycerRemoval).toHaveBeenCalledTimes(3);
    expect(removeAction().disabled).toBe(true);
  });

  it("closes once Traycer is removed", async () => {
    checkTraycerRemoval.mockResolvedValue(STOPPED);
    uninstallTraycer.mockResolvedValue({
      kind: "removed",
      removedHost: true,
      deregisteredService: true,
      serviceRegistrationRetained: false,
      serviceWarning: null,
      removedLoginItem: false,
    });
    await openDialog();

    fireEvent.click(removeAction());
    await settle();

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("settings-quit-after-uninstall")).toBeTruthy();
  });
});
