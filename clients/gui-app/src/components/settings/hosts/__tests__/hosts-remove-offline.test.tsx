import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { AuthService } from "@/lib/auth/auth-service";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SandboxRemoveOfflineDialog } from "@/components/hosts/sandbox-confirm-dialogs";

function row(
  id: string,
  state: SandboxSummary["state"],
  kind: SandboxSummary["kind"],
): SandboxSummary {
  return sandboxSummaryFixture({
    id,
    hostId: `host-${id}`,
    state,
    kind,
    displayName: id,
    frozen: false,
  });
}

function renderDialog(
  targets: readonly SandboxSummary[],
  onOpenChange: (open: boolean) => void,
): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = (
    <QueryClientProvider client={client}>
      <HostRuntimeTestProvider>
        <SandboxRemoveOfflineDialog
          open
          targets={targets}
          onOpenChange={onOpenChange}
        />
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
  render(tree);
}

describe("Remove N offline sandboxes", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists sandboxes once, destroys failed and stopped, and leaves suspended", async () => {
    const failed = row("failed-box", "failed", "agent");
    const stopped = row("stopped-box", "stopped", "agent");
    const suspended = row("suspended-box", "suspended", "agent");
    const automation = row("automation-box", "stopped", "automation");
    const listed = [failed, stopped, suspended, automation];
    const listSandboxes = vi
      .spyOn(AuthService.prototype, "listSandboxes")
      .mockResolvedValue({ kind: "ok", response: { sandboxes: listed } });
    const destroySandbox = vi
      .spyOn(AuthService.prototype, "destroySandbox")
      .mockResolvedValue({ kind: "ok", settled: true });

    renderDialog(listed, () => undefined);
    const names = screen.getByTestId("sandbox-destroy-all-idle-targets");
    expect(names.textContent).toContain("failed-box");
    expect(names.textContent).toContain("stopped-box");
    expect(names.textContent).toContain("suspended-box");
    expect(names.textContent).not.toContain("automation-box");
    expect(
      screen.getByRole("heading", { name: "Remove 3 offline sandboxes" }),
    ).toBeTruthy();

    const confirm = screen.getByTestId("confirm-action");
    await act(async () => {
      await Promise.resolve();
    });
    expect(confirm instanceof HTMLButtonElement && confirm.disabled).toBe(
      false,
    );
    await act(() => {
      fireEvent.click(confirm);
      return Promise.resolve();
    });
    expect(await screen.findByText("failed-box · destroyed")).toBeTruthy();
    expect(screen.getByText("stopped-box · destroyed")).toBeTruthy();
    expect(
      screen.getByText("suspended-box · no longer idle, left as it is"),
    ).toBeTruthy();
    expect(listSandboxes).toHaveBeenCalledTimes(1);
    expect(destroySandbox).toHaveBeenCalledTimes(2);
    const destroyedIds = destroySandbox.mock.calls.map((call) => call[0]);
    expect([...destroyedIds].sort()).toEqual(["failed-box", "stopped-box"]);
  });

  it("does not list or destroy when Cancel is pressed", async () => {
    const stopped = row("stopped-box", "stopped", "agent");
    const listSandboxes = vi
      .spyOn(AuthService.prototype, "listSandboxes")
      .mockResolvedValue({ kind: "ok", response: { sandboxes: [stopped] } });
    const destroySandbox = vi
      .spyOn(AuthService.prototype, "destroySandbox")
      .mockResolvedValue({ kind: "ok", settled: true });
    const onOpenChange = vi.fn();
    renderDialog([stopped], onOpenChange);
    await act(() => {
      fireEvent.click(screen.getByTestId("confirm-cancel"));
      return Promise.resolve();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(listSandboxes).not.toHaveBeenCalled();
    expect(destroySandbox).not.toHaveBeenCalled();
  });
});
