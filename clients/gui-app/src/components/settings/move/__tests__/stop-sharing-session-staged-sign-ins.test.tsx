import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  currentAuthService,
  FOLDER,
  makeHarness,
  preview,
  providerList,
  successful,
  failed,
  started,
  staged,
  renderSession,
  requestCount,
  loginAnswer,
  type HostResponse,
} from "./stop-sharing-session-test-support";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});

describe("Stop sharing staged sign-ins", () => {
  it("keeps an installation-pending sign-in visible while readers remain", async () => {
    let awaitCount = 0;
    const held = new Promise<HostResponse>(() => undefined);
    const harness = makeHarness(({ method, params }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin") return successful(started("held-admission", null));
      if (method === "providers.awaitLogin") {
        awaitCount += 1;
        if (awaitCount === 1) return successful(staged("folder-one"));
        if (awaitCount === 2) return successful({ ...loginAnswer(null), installation: { kind: "waiting-for-readers", admissionId: "held-admission", count: 1 } });
        return held;
      }
      if (method === "environment.move.stop")
        return successful({ outcome: "stopped", profileResults: [{ providerId: "codex", profileId: "folder-one", signIn: "installation-pending" }] });
      return failed("E_UNEXPECTED", `unexpected method: ${method} ${JSON.stringify(params)}`);
    });
    await renderSession(harness.client, { showListAfterStop: false, showToaster: true }, null);
    fireEvent.click(within(await screen.findByTestId("personal-leave-codex-folder-one")).getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByText("Work: Not ready yet");
    await waitFor(() => expect(awaitCount).toBe(3));
    expect(harness.relay.unaryRequests.filter((request) => request.method === "providers.awaitLogin").at(-1)?.params).toMatchObject({ providerId: "codex", profileId: "held-admission", lastSeenReaderCount: 1 });
    expect(screen.getByText("Work: Not ready yet")).toBeTruthy();
  });

  it("dismisses an installation-pending toast when the sheet owner unmounts", async () => {
    let awaitCount = 0;
    const held = new Promise<HostResponse>(() => undefined);
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin") return successful(started("held-admission", null));
      if (method === "providers.awaitLogin") {
        awaitCount += 1;
        if (awaitCount === 1) return successful(staged("folder-one"));
        if (awaitCount === 2) return successful({ ...loginAnswer(null), installation: { kind: "waiting-for-readers", admissionId: "held-admission", count: 1 } });
        return held;
      }
      if (method === "environment.move.stop")
        return successful({ outcome: "stopped", profileResults: [{ providerId: "codex", profileId: "folder-one", signIn: "installation-pending" }] });
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(harness.client, { showListAfterStop: false, showToaster: true }, null);
    fireEvent.click(within(await screen.findByTestId("personal-leave-codex-folder-one")).getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByText("Work: Not ready yet");
    await waitFor(() => expect(awaitCount).toBe(3));
    cleanup();
    expect(screen.queryByText("Work: Not ready yet")).toBeNull();
  });

  it.each(["skipped", "installed"] as const)(
    "releases a staged sign-in after Stop returns %s only when it was not used",
    async (signIn) => {
      const harness = makeHarness(({ method }) => {
        if (method === "environment.move.stopPreview")
          return successful(preview([FOLDER("folder-one", "Work", "offered")]));
        if (method === "providers.list") return successful(providerList([]));
        if (method === "providers.startLogin")
          return successful(started("held-admission", null));
        if (method === "providers.awaitLogin")
          return successful(staged("folder-one"));
        if (method === "providers.cancelLogin")
          return successful({ cancelled: true });
        if (method === "environment.move.stop")
          return successful({
            outcome: "stopped",
            profileResults: [
              { providerId: "codex", profileId: "folder-one", signIn },
            ],
          });
        return failed("E_UNEXPECTED", `unexpected method: ${method}`);
      });
      await renderSession(harness.client, { showListAfterStop: false, showToaster: false }, null);
      fireEvent.click(within(await screen.findByTestId("personal-leave-codex-folder-one")).getByRole("button", { name: "Sign in" }));
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
      await screen.findByText("Signed in");
      fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
      await screen.findByTestId("stop-complete");
      if (signIn === "skipped") {
        await waitFor(() => expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(1));
        expect(harness.relay.unaryRequests.find((request) => request.method === "providers.cancelLogin")?.params).toMatchObject({ providerId: "codex", profileId: null });
      } else {
        expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(0);
      }
    },
  );
});

