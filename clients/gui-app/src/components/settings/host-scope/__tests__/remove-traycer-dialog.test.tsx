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
  waitFor,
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
const openLink = vi.hoisted(() =>
  vi.fn<(url: string, kind: string, event: unknown) => Promise<void>>(),
);

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLink,
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  checkTraycerRemoval.mockReset();
  uninstallTraycer.mockReset();
  openLink.mockReset();
  openLink.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Runs only the explicit polling interval and its render. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function openDialog(): Promise<void> {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RunnerHostProvider
        runnerHost={createFakeRunnerHost({
          hostManagement: buildOverviewManagement({
            checkTraycerRemoval,
            uninstallTraycer,
            // The desktop saves the removal as it starts.
            getRemovalState: () =>
              Promise.resolve({
                removedByUser: uninstallTraycer.mock.calls.length > 0,
              }),
          }),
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
  await waitFor(() => expect(checkTraycerRemoval).toHaveBeenCalledOnce());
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
    {
      state: "a service between crashes",
      answer: { kind: "relaunching" } as const,
    },
    { state: "a running host with nothing on it", answer: IDLE },
  ])(
    "waits for the first answer, then allows removal over $state",
    async ({ answer }) => {
      const first = Promise.withResolvers<TraycerRemovalCheck>();
      checkTraycerRemoval.mockReturnValue(first.promise);
      await openDialog();

      expect(removeAction().disabled).toBe(true);

      first.resolve(answer);
      await waitFor(() => expect(removeAction().disabled).toBe(false));
      expect(dialog().textContent).not.toContain("Running sessions");
    },
  );

  it("names the one open terminal and says to close it", async () => {
    checkTraycerRemoval.mockResolvedValue(TERMINAL_OPEN);
    await openDialog();

    await waitFor(() =>
      expect(dialog().textContent).toContain("Running sessions"),
    );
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

    await waitFor(() =>
      expect(dialog().textContent).toContain("Work in progress"),
    );
    expect(dialog().textContent).toContain("Work in progress");
    expect(screen.queryByTestId("known-host-sessions")).toBeNull();
    expect(removeAction().disabled).toBe(true);
  });

  it.each([
    {
      state: "an older service that keeps crashing",
      ask: () =>
        Promise.resolve<TraycerRemovalCheck>({
          kind: "recovery",
          message:
            "Traycer keeps crashing and can't be removed yet. Save your work, restart this computer, then try again.",
        }),
      message: "Save your work, restart this computer, then try again.",
    },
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

      await waitFor(() => expect(dialog().textContent).toContain(message));
      expect(dialog().textContent).toContain(message);
      const help = screen.getByRole("button", { name: "Removal help" });
      const cancel = screen.getByRole("button", { name: "Cancel" });
      expect(help.className).toContain("underline");
      expect(
        help.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(removeAction().disabled).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(checkTraycerRemoval).toHaveBeenCalledTimes(2));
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
    await waitFor(() => expect(checkTraycerRemoval).toHaveBeenCalledTimes(2));
    const help = await screen.findByRole("button", { name: "Removal help" });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(help.className.split(/\s+/)).toContain("underline");
    expect(help.parentElement).toBe(cancel.parentElement);
    expect(
      help.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(help);

    expect(openLink).toHaveBeenCalledExactlyOnceWith(
      "https://docs.traycer.ai/install#removal-help",
      "docs",
      null,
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
  it("keeps help and recovery visible after a relaunch fails to stop", async () => {
    checkTraycerRemoval.mockResolvedValue({ kind: "relaunching" });
    uninstallTraycer.mockResolvedValue({
      kind: "declined",
      message: "Save your work before stopping the service.",
    });
    await openDialog();
    await waitFor(() => expect(removeAction().disabled).toBe(false));
    fireEvent.click(removeAction());
    await screen.findByText("Save your work before stopping the service.");
    expect(screen.getByRole("button", { name: "Removal help" })).toBeTruthy();
    await waitFor(() => expect(removeAction().disabled).toBe(false));
  });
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

      await waitFor(() => expect(removeAction().disabled).toBe(false));
      fireEvent.click(removeAction());
      await waitFor(() => expect(uninstallTraycer).toHaveBeenCalledOnce());
      await advance(REFRESH_MS);
      expect(checkTraycerRemoval).toHaveBeenCalledOnce();

      settleAttempt(attempt);
      await waitFor(() => {
        expect(dialog()).toBeTruthy();
        expect(checkTraycerRemoval.mock.calls.length).toBeGreaterThan(1);
        expect(removeAction().disabled).toBe(true);
      });

      newer.resolve(STOPPED);
      await waitFor(() => expect(removeAction().disabled).toBe(false));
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
    await waitFor(() => expect(removeAction().disabled).toBe(false));
    await advance(REFRESH_MS);
    await waitFor(() => expect(checkTraycerRemoval).toHaveBeenCalledTimes(2));

    fireEvent.click(removeAction());
    earlier.resolve(STOPPED);
    attempt.resolve({
      kind: "declined",
      message: "Finish work and close terminals first.",
    });
    await waitFor(() => expect(checkTraycerRemoval).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(removeAction().disabled).toBe(true));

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

    await waitFor(() => expect(removeAction().disabled).toBe(false));
    fireEvent.click(removeAction());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("settings-quit-after-uninstall")).toBeTruthy();
  });

  it("keeps a checked retry available when cleanup reports a partial removal", async () => {
    checkTraycerRemoval.mockResolvedValue(STOPPED);
    uninstallTraycer.mockResolvedValue({
      kind: "incomplete",
      removedHost: false,
      deregisteredService: false,
      serviceRegistrationRetained: null,
      serviceWarning: null,
      removedLoginItem: true,
    });
    await openDialog();

    await waitFor(() => expect(removeAction().disabled).toBe(false));
    fireEvent.click(removeAction());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(screen.getByText("Traycer removal incomplete")).toBeTruthy();
    expect(screen.getByTestId("settings-retry-uninstall")).toBeTruthy();
  });
});
