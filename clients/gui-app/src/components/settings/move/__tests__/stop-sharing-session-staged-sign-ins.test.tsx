import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Toaster } from "sonner";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { providersMutationKeys } from "@/lib/query-keys";
import { providerState } from "@/components/providers/__tests__/profile-pin-fixtures";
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
  providerProfile,
  type RemoteHarness,
  mountSession,
} from "./stop-sharing-session-test-support";

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return { ...actual, useAuthService: () => currentAuthService() };
});

function cancelParams(relay: RemoteHarness["relay"]): unknown[] {
  return relay.unaryRequests
    .filter((request) => request.method === "providers.cancelLogin")
    .map((request) => request.params);
}

describe("Stop sharing staged sign-ins", () => {
  it("keeps the sibling sheet's admission when the first independent root unmounts", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin")
        return successful(started("shared-admission", null));
      if (method === "providers.awaitLogin")
        return successful(staged("folder-one"));
      if (method === "providers.cancelLogin")
        return successful({ cancelled: true });
      if (method === "environment.move.stop")
        return successful({
          outcome: "stopped",
          profileResults: [
            {
              providerId: "codex",
              profileId: "folder-one",
              signIn: "installed",
            },
          ],
        });
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    harness.session.start();
    await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
    const options = { showListAfterStop: false, showToaster: false } as const;
    const rootA = mountSession(
      harness.client,
      harness.queryClient,
      options,
      null,
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-one"),
      ).getByRole("button", { name: "Sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");

    const rootB = mountSession(
      harness.client,
      harness.queryClient,
      options,
      null,
    );
    await waitFor(() =>
      expect(
        screen.getAllByTestId("personal-leave-codex-folder-one"),
      ).toHaveLength(2),
    );
    const secondRow = screen.getAllByTestId(
      "personal-leave-codex-folder-one",
    )[1];
    fireEvent.click(within(secondRow).getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.startLogin")).toBe(2),
    );
    await waitFor(() =>
      expect(screen.getAllByText("Signed in")).toHaveLength(2),
    );
    const holders = harness.relay.unaryRequests
      .filter((request) => request.method === "providers.startLogin")
      .map(
        (request) => (request.params as { readonly holderId: string }).holderId,
      );
    expect(holders).toHaveLength(2);
    expect(holders[0]).not.toBe(holders[1]);

    rootA.unmount();
    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(1),
    );
    expect(
      harness.relay.unaryRequests.find(
        (request) => request.method === "providers.cancelLogin",
      )?.params,
    ).toEqual({ providerId: "codex", profileId: null, holderId: holders[0] });
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(
      harness.relay.unaryRequests.find(
        (request) => request.method === "environment.move.stop",
      )?.params,
    ).toMatchObject({
      profileSignIns: [
        {
          providerId: "codex",
          profileId: "folder-one",
          signIn: { kind: "signed-in", admissionId: "shared-admission" },
        },
      ],
    });
    expect(
      harness.relay.unaryRequests.some(
        (request) =>
          request.method === "providers.cancelLogin" &&
          (request.params as { holderId: string }).holderId === holders[1],
      ),
    ).toBe(false);
    rootB.unmount();
  });

  it("resets only rows named by a matching stale admission and leaves the sheet open", async () => {
    const rows = [
      FOLDER("folder-one", "Work", "offered"),
      FOLDER("folder-two", "Home", "offered"),
      FOLDER("folder-three", "Studio", "offered"),
    ];
    let startedCount = 0;
    let stopCount = 0;
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful({
          ...preview(rows),
          needsChoice: [
            {
              row: {
                kind: "variable",
                key: "EDITOR",
                os: null,
                label: "Editor",
                detail: null,
              },
              reason: "edited_here",
              origin: "changed_here",
              usedBy: [],
            },
          ],
        });
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin") {
        startedCount += 1;
        return successful(
          started(startedCount === 1 ? "admission-one" : "admission-two", null),
        );
      }
      if (method === "providers.awaitLogin")
        return successful(
          staged(startedCount === 1 ? "folder-one" : "folder-two"),
        );
      if (method === "providers.cancelLogin")
        return successful({ cancelled: false });
      if (method === "environment.move.stop") {
        stopCount += 1;
        if (stopCount > 1)
          return successful({ outcome: "stopped", profileResults: null });
        return successful({
          outcome: "sign-ins-stale",
          staleSignIns: [
            {
              providerId: "codex",
              profileId: "folder-one",
              admissionId: "admission-one",
            },
            {
              providerId: "codex",
              profileId: "folder-two",
              admissionId: "other-admission",
            },
          ],
        });
      }
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: false },
      null,
    );
    const firstRow = await screen.findByTestId(
      "personal-leave-codex-folder-one",
    );
    fireEvent.click(within(firstRow).getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-two"),
      ).getByRole("button", { name: "Sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(screen.getAllByText("Signed in")).toHaveLength(2),
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-three"),
      ).getByRole("button", { name: "Skip" }),
    );
    fireEvent.click(
      screen.getByTestId(
        "stop-sharing-choice-variable-EDITOR-remove_from_this_computer",
      ),
    );
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await waitFor(() =>
      expect(requestCount(harness.relay, "environment.move.stop")).toBe(1),
    );
    await screen.findByRole("button", { name: "Sign in" });
    const holders = harness.relay.unaryRequests
      .filter((request) => request.method === "providers.startLogin")
      .map(
        (request) => (request.params as { readonly holderId: string }).holderId,
      );
    expect(holders).toHaveLength(2);
    expect(screen.getByTestId("stop-sharing-sheet")).toBeTruthy();
    expect(
      within(screen.getByTestId("personal-leave-codex-folder-one")).getByRole(
        "button",
        { name: "Sign in" },
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("personal-leave-codex-folder-two")).getByText(
        "Signed in",
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("personal-leave-codex-folder-three")).getByRole(
        "button",
        { name: "Undo" },
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(1),
    );
    expect(cancelParams(harness.relay)).toEqual([
      { providerId: "codex", profileId: null, holderId: holders[0] },
    ]);
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByTestId("stop-complete");
    expect(
      harness.relay.unaryRequests
        .filter((request) => request.method === "environment.move.stop")
        .at(-1)?.params,
    ).toMatchObject({
      choices: [
        {
          kind: "variable",
          key: "EDITOR",
          choice: "remove_from_this_computer",
        },
      ],
    });
    await waitFor(() =>
      expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(2),
    );
    expect(cancelParams(harness.relay)).toEqual([
      { providerId: "codex", profileId: null, holderId: holders[0] },
      { providerId: "codex", profileId: null, holderId: holders[1] },
    ]);
  });

  it("follows a joined Stop's selected admission from its folder and reader count", async () => {
    let awaitCount = 0;
    const harness = makeHarness(({ method, params }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin")
        return successful(started("admission-one", null));
      if (method === "providers.awaitLogin") {
        awaitCount += 1;
        if (awaitCount === 1) return successful(staged("folder-one"));
        if (awaitCount === 2)
          return successful({
            ...loginAnswer(null),
            installation: {
              kind: "waiting-for-readers",
              admissionId: "admission-two",
              count: 1,
            },
          });
        return successful({
          ...loginAnswer(null),
          state: providerState({
            providerId: "codex",
            authStatus: "authenticated",
            profiles: [providerProfile("folder-one", "Work", [])],
          }),
        });
      }
      if (method === "environment.move.stop")
        return successful({
          outcome: "stopped",
          profileResults: [
            {
              providerId: "codex",
              profileId: "folder-one",
              signIn: "installation-pending",
            },
          ],
        });
      return failed(
        "E_UNEXPECTED",
        `unexpected method: ${method} ${JSON.stringify(params)}`,
      );
    });
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: true },
      null,
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-one"),
      ).getByRole("button", { name: "Sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await screen.findByText("Work: Not ready yet");
    await waitFor(() => expect(awaitCount).toBe(3));
    const awaitRequests = harness.relay.unaryRequests.filter(
      (request) => request.method === "providers.awaitLogin",
    );
    expect(awaitRequests[1]?.params).toMatchObject({
      providerId: "codex",
      profileId: "folder-one",
      lastSeenReaderCount: null,
    });
    expect(awaitRequests[2]?.params).toMatchObject({
      providerId: "codex",
      profileId: "admission-two",
      lastSeenReaderCount: 1,
    });
    await screen.findByText("Work: Signed in");
  });

  it("expires the terminal status toast after sign-in completes", async () => {
    let awaitCount = 0;
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin")
        return successful(started("held-admission", null));
      if (method === "providers.awaitLogin") {
        awaitCount += 1;
        if (awaitCount === 1) return successful(staged("folder-one"));
        if (awaitCount === 2)
          return successful({
            ...loginAnswer(null),
            installation: {
              kind: "waiting-for-readers",
              admissionId: "held-admission",
              count: 1,
            },
          });
        return successful({
          ...loginAnswer(null),
          state: providerState({
            providerId: "codex",
            authStatus: "authenticated",
            profiles: [providerProfile("folder-one", "Work", [])],
          }),
        });
      }
      if (method === "environment.move.stop")
        return successful({
          outcome: "stopped",
          profileResults: [
            {
              providerId: "codex",
              profileId: "folder-one",
              signIn: "installation-pending",
            },
          ],
        });
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    await renderSession(
      harness.client,
      { showListAfterStop: false, showToaster: true },
      null,
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-one"),
      ).getByRole("button", { name: "Sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await vi.waitFor(() => expect(awaitCount).toBe(3));
    await screen.findByText("Work: Signed in");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_201);
    });
    expect(screen.queryByText("Work: Signed in")).toBeNull();
  });

  it("dismisses an installation-pending toast when the sheet owner unmounts", async () => {
    const harness = makeHarness(({ method }) => {
      if (method === "environment.move.stopPreview")
        return successful(preview([FOLDER("folder-one", "Work", "offered")]));
      if (method === "providers.list") return successful(providerList([]));
      if (method === "providers.startLogin")
        return successful(started("held-admission", null));
      if (method === "providers.awaitLogin")
        return successful(staged("folder-one"));
      if (method === "environment.move.stop")
        return successful({
          outcome: "stopped",
          profileResults: [
            {
              providerId: "codex",
              profileId: "folder-one",
              signIn: "installation-pending",
            },
          ],
        });
      return failed("E_UNEXPECTED", `unexpected method: ${method}`);
    });
    harness.session.start();
    await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
    const toasterRoot = render(<Toaster />);
    const sessionRoot = mountSession(
      harness.client,
      harness.queryClient,
      { showListAfterStop: false, showToaster: false },
      null,
    );
    fireEvent.click(
      within(
        await screen.findByTestId("personal-leave-codex-folder-one"),
      ).getByRole("button", { name: "Sign in" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await screen.findByText("Signed in");
    harness.relay.silentMethods.add("providers.awaitLogin");
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await within(toasterRoot.container).findByText("Work: Not ready yet");
    const held = harness.queryClient.getMutationCache().findAll({
      mutationKey: providersMutationKeys.awaitLogin(),
      status: "pending",
    });
    expect(held).toHaveLength(1);
    const variables: unknown = held[0]?.state.variables;
    if (
      typeof variables !== "object" ||
      variables === null ||
      !("signal" in variables) ||
      !(variables.signal instanceof AbortSignal)
    )
      throw new Error("expected the pending await's signal");
    const signal = variables.signal;
    expect(signal.aborted).toBe(false);
    sessionRoot.unmount();
    expect(signal.aborted).toBe(true);
    await waitFor(() =>
      expect(
        within(toasterRoot.container).queryByText("Work: Not ready yet"),
      ).toBeNull(),
    );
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
      await renderSession(
        harness.client,
        { showListAfterStop: false, showToaster: false },
        null,
      );
      fireEvent.click(
        within(
          await screen.findByTestId("personal-leave-codex-folder-one"),
        ).getByRole("button", { name: "Sign in" }),
      );
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
      await screen.findByText("Signed in");
      fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
      await screen.findByTestId("stop-complete");
      if (signIn === "skipped") {
        await waitFor(() =>
          expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(1),
        );
        expect(
          harness.relay.unaryRequests.find(
            (request) => request.method === "providers.cancelLogin",
          )?.params,
        ).toMatchObject({ providerId: "codex", profileId: null });
      } else {
        expect(requestCount(harness.relay, "providers.cancelLogin")).toBe(0);
      }
    },
  );
});
