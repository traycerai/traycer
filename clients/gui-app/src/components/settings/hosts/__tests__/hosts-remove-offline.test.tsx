import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { AuthService } from "@/lib/auth/auth-service";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { poolSource } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  SandboxRemoveOfflineDialog,
  type RemovableOfflineSandbox,
} from "@/components/hosts/sandbox-confirm-dialogs";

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

function offered(sandbox: SandboxSummary): RemovableOfflineSandbox {
  return { sandbox, shortId: sandbox.hostId.slice(-4) };
}

function renderDialog(
  targets: readonly RemovableOfflineSandbox[],
  onOpenChange: (open: boolean) => void,
): () => void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = (role: "admin" | "viewer") => (
    <QueryClientProvider client={client}>
      <HostRuntimeTestProvider>
        <ConfigurationSourceContext.Provider value={poolSource(role)}>
          <SandboxRemoveOfflineDialog
            open
            targets={targets}
            onOpenChange={onOpenChange}
          />
        </ConfigurationSourceContext.Provider>
      </HostRuntimeTestProvider>
    </QueryClientProvider>
  );
  const view = render(tree("admin"));
  return () => view.rerender(tree("viewer"));
}

describe("Remove N offline sandboxes", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists sandboxes once, destroys failed and stopped, and skips a sandbox suspended since opening", async () => {
    const failed = row("failed-box", "failed", "agent");
    const stopped = row("stopped-box", "stopped", "agent");
    const changed = row("suspended-box", "stopped", "agent");
    const automation = row("automation-box", "stopped", "automation");
    const listed = [
      failed,
      stopped,
      { ...changed, state: "suspended" as const },
      automation,
    ];
    const listSandboxes = vi
      .spyOn(AuthService.prototype, "listSandboxes")
      .mockResolvedValue({ kind: "ok", response: { sandboxes: listed } });
    const destroySandbox = vi
      .spyOn(AuthService.prototype, "destroySandbox")
      .mockResolvedValue({ kind: "ok", settled: true });

    renderDialog(
      [failed, stopped, changed, automation].map(offered),
      () => undefined,
    );
    const names = screen.getByTestId("sandbox-destroy-all-idle-targets");
    expect(names.textContent).toContain("failed-box");
    expect(names.textContent).toContain("stopped-box");
    expect(names.textContent).toContain("suspended-box");
    expect(names.textContent).not.toContain("automation-box");
    expect(
      screen.getByRole("heading", { name: "Destroy 3 offline sandboxes?" }),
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
    for (const call of destroySandbox.mock.calls) {
      expect(call[1]).toBe("offline");
      expect(call[2]).toBe(true);
    }
  });

  it("maps a server transition_conflict on a stale-snapshot offline target to skipped and keeps offline guard on retry", async () => {
    const stopped = row("stopped-box", "stopped", "agent");
    const failed = row("failed-box", "failed", "agent");
    vi.spyOn(AuthService.prototype, "listSandboxes").mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [stopped, failed] },
    });
    const destroySandbox = vi
      .spyOn(AuthService.prototype, "destroySandbox")
      .mockImplementation((sandboxId) => {
        if (sandboxId === "stopped-box") {
          return Promise.resolve({
            kind: "refused",
            status: 409,
            code: SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
            reason: null,
            message: null,
            shortfallMc: null,
            newRateMcPerHour: null,
            currentAwakeBurnMcPerHour: null,
          });
        }
        return Promise.resolve({
          kind: "network-error",
          detail: "temporary outage",
        });
      });

    renderDialog([offered(stopped), offered(failed)], () => undefined);
    const confirm = screen.getByTestId("confirm-action");
    await act(async () => {
      await Promise.resolve();
    });
    await act(() => {
      fireEvent.click(confirm);
      return Promise.resolve();
    });
    expect(
      await screen.findByText("stopped-box · no longer idle, left as it is"),
    ).toBeTruthy();
    expect(screen.getByText(/failed-box · /)).toBeTruthy();
    expect(destroySandbox).toHaveBeenCalledWith("stopped-box", "offline", true);
    expect(destroySandbox).toHaveBeenCalledWith("failed-box", "offline", true);

    // Retry the failed target: must still carry the "offline" precondition.
    destroySandbox.mockClear();
    destroySandbox.mockResolvedValueOnce({ kind: "ok", settled: true });
    const retry = screen.getByTestId("confirm-action");
    await act(() => {
      fireEvent.click(retry);
      return Promise.resolve();
    });
    expect(await screen.findByText("failed-box · destroyed")).toBeTruthy();
    expect(destroySandbox).toHaveBeenCalledTimes(1);
    expect(destroySandbox).toHaveBeenCalledWith("failed-box", "offline", true);
  });

  it("tells two sandboxes of one name apart by the short id each row shows", () => {
    const first = {
      ...row("venue-a", "stopped", "agent"),
      displayName: "Venue",
    };
    const second = {
      ...row("venue-b", "failed", "agent"),
      displayName: "Venue",
    };
    renderDialog(
      [
        { sandbox: first, shortId: "a1b2" },
        { sandbox: second, shortId: "c3d4" },
      ],
      () => undefined,
    );
    const lines = [
      ...screen.getByTestId("sandbox-destroy-all-idle-targets").children,
    ].map((line) => line.textContent);
    expect(lines).toEqual(["Venuea1b2", "Venuec3d4"]);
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
    renderDialog([offered(stopped)], onOpenChange);
    await act(() => {
      fireEvent.click(screen.getByTestId("confirm-cancel"));
      return Promise.resolve();
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(listSandboxes).not.toHaveBeenCalled();
    expect(destroySandbox).not.toHaveBeenCalled();
  });

  it("closes an unsubmitted offer when the configuration role is revoked", () => {
    const stopped = row("stopped-box", "stopped", "agent");
    const onOpenChange = vi.fn();
    const demote = renderDialog([offered(stopped)], onOpenChange);
    demote();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.getByTestId("confirm-action").hasAttribute("disabled")).toBe(
      true,
    );
  });

  it("keeps a pending removal and its result after demotion, then blocks Retry", async () => {
    const stopped = row("stopped-box", "stopped", "agent");
    vi.spyOn(AuthService.prototype, "listSandboxes").mockResolvedValue({
      kind: "ok",
      response: { sandboxes: [stopped] },
    });
    const started = Promise.withResolvers<void>();
    const finishDestroy = Promise.withResolvers<{
      readonly kind: "network-error";
      readonly detail: string;
    }>();
    const destroySandbox = vi
      .spyOn(AuthService.prototype, "destroySandbox")
      .mockImplementation(() => {
        started.resolve();
        return finishDestroy.promise;
      });
    const onOpenChange = vi.fn();
    const demote = renderDialog([offered(stopped)], onOpenChange);
    fireEvent.click(screen.getByTestId("confirm-action"));
    await started.promise;
    demote();
    expect(onOpenChange).not.toHaveBeenCalled();
    finishDestroy.resolve({
      kind: "network-error",
      detail: "temporary outage",
    });
    expect(await screen.findByText(/stopped-box · /)).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
    const retry = screen.getByTestId("confirm-action");
    expect(retry.textContent).toContain("Retry");
    expect(retry.hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    expect(destroySandbox).toHaveBeenCalledTimes(1);
  });
});
