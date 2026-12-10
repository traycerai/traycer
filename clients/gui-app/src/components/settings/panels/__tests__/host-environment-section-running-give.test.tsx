import {
  mocks,
  toasts,
  openGive,
  startRunningGiveThenClose,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider, hashKey } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { type MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { hostQueryKeys } from "@/lib/query-keys";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { type HostRpcRegistry } from "@/lib/host";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import {
  setTeamEnvironmentCloudOverride,
  teamHostBoundary,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GIVE_ATTEMPT_ID,
  GIVE_PLAN,
  GIVE_TARGET,
  giveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_LINE,
  GIVE_STAGE,
  PERSON_OWNER,
  TEAM_OWNER,
  giveCalls,
  giveHostHandlers,
  installGiveAcceptanceTransport,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";
import { HandedGiveEndings } from "@/components/settings/move/handed-give-endings";
import { useAuthStore } from "@/stores/auth/auth-store";

describe("TeamGiveDialog while its give is running", () => {
  it.each(["given", "ended"] as const)(
    "hands an open give to the watcher for %s",
    async (ending) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.status": () => status,
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(
        await screen.findByTestId("team-computer-transfer-progress"),
      ).toBeTruthy();
      section.unmount();
      expect(useHandedGivesStore.getState().gives).toHaveLength(1);
      const teamRead = Promise.withResolvers<HostOwnershipResult>();
      const previousReads = mocks.auth.readHostOwnership.mock.calls.length;
      if (ending === "given") {
        mocks.auth.readHostOwnership.mockReturnValue(teamRead.promise);
        status = environmentStatusFixture({ move: null });
      } else {
        status = giveMoveStatus("needs_person", GIVE_ATTEMPT_ID, GIVE_TARGET);
      }
      render(
        <QueryClientProvider client={section.queryClient}>
          <HandedGiveEndings />
        </QueryClientProvider>,
      );
      if (ending === "given") {
        await waitFor(() =>
          expect(
            mocks.auth.readHostOwnership.mock.calls.length,
          ).toBeGreaterThan(previousReads),
        );
        await act(async () => {
          teamRead.resolve(ownershipResult(TEAM_OWNER));
          await teamRead.promise;
        });
      }
      await waitFor(() =>
        expect(useHandedGivesStore.getState().gives).toHaveLength(0),
      );
      if (ending === "given") {
        expect(toasts.success).not.toHaveBeenCalled();
        expect(toasts.error).not.toHaveBeenCalled();
        expect(toasts.info).not.toHaveBeenCalled();
        expect(toasts.warning).not.toHaveBeenCalled();
        expect(toasts.message).not.toHaveBeenCalled();
      } else
        expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
          "Giving this computer to Acme was not finished.",
        );
    },
  );

  it("takes a handed give back when the card remounts", async () => {
    const { section } = await startRunningGiveThenClose();
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(1);
    section.remount();
    await waitFor(() =>
      expect(useHandedGivesStore.getState().gives).toHaveLength(0),
    );
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("settles a handed give silently after a different user signs in", async () => {
    const { section } = await startRunningGiveThenClose();
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(1);
    useAuthStore.setState({
      contextMetadata: { userId: "another-user", username: "Other" },
    });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(useHandedGivesStore.getState().gives).toHaveLength(0),
    );
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["continue", "cancel"] as const)(
    "holds an unknown start with unreadable status, then %s",
    async (action) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status: EnvironmentStatusResponseV13 | null = null;
      mocks.auth.readHostOwnership
        .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
        .mockResolvedValue(ownershipResult(TEAM_OWNER));
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.start": (request) => {
          calls.starts.push(request);
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "give",
            method: "environment.move.start",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          if (status === null) throw new Error("unreadable status");
          return status;
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      const notice =
        "No reply came back from the Traycer host, so this may or may not have gone through.";
      expect(await screen.findByText(notice)).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(screen.queryByText(GIVE_LINE)).toBeNull();
      expect(toasts.error).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
      if (action === "cancel") {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        status = environmentStatusFixture({ move: null });
      } else {
        status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
      }
      await act(async () => {
        await section.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.status"),
        });
      });
      if (action === "continue") {
        await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
        expect(
          screen
            .getByRole("button", { name: "Cancel" })
            .hasAttribute("disabled"),
        ).toBe(true);
        status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
        await act(async () => {
          await section.queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes("environment.status"),
          });
        });
      }
      expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
      expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it("lets a never-ran start be retried with its failure inline", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "start never ran",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(await screen.findByText("start never ran")).toBeTruthy();
    const confirm = screen.getByRole("button", {
      name: "Confirm at this computer",
    });
    expect(confirm.hasAttribute("disabled")).toBe(false);
    expect(
      screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen.queryByText(
        "No reply came back from the Traycer host, so this may or may not have gone through.",
      ),
    ).toBeNull();
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(1);
    fireEvent.click(confirm);
    await waitFor(() => expect(calls.starts).toHaveLength(2));
  });

  it("follows a lost start answer through the matching attempt to its receipt", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
      .mockResolvedValue(ownershipResult(TEAM_OWNER));
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    expect(screen.queryByText("answer lost")).toBeNull();
    status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["stage", "acceptance"] as const)(
    "retries when the %s answer is lost before start",
    async (where) => {
      const calls = giveCalls();
      const events: string[] = [];
      await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.stage": (request) => {
          calls.stages.push(request);
          if (where === "stage")
            throw new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "answer lost",
              requestId: "give",
              method: "environment.move.stage",
              fatalDetails: null,
            });
          return GIVE_STAGE;
        },
      });
      if (where === "acceptance") {
        const auth = teamHostBoundary.auth;
        if (auth === null) throw new Error("missing auth fixture");
        const cloud = auth.environmentCloud();
        setTeamEnvironmentCloudOverride({
          ...cloud,
          transport: () => Promise.reject(new TypeError("network lost")),
        });
      } else installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(
        await screen.findByText(
          where === "stage" ? "answer lost" : "Connect to manage settings.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          "No reply came back from the Traycer host, so this may or may not have gone through.",
        ),
      ).toBeNull();
      expect(calls.starts).toHaveLength(0);
      const confirm = screen.getByRole("button", {
        name: "Confirm at this computer",
      });
      await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
      fireEvent.click(confirm);
      await waitFor(() => expect(calls.stages).toHaveLength(2));
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it.each(["person", "unreadable then person", "closed"] as const)(
    "settles an unseen lost start for %s",
    async (caseName) => {
      const calls = giveCalls();
      const events: string[] = [];
      const first = Promise.withResolvers<HostOwnershipResult>();
      const next = Promise.withResolvers<HostOwnershipResult>();
      const readStarted = Promise.withResolvers<void>();
      let ownerReads = 0;
      let statusReads = 0;
      mocks.auth.readHostOwnership.mockImplementation(() => {
        ownerReads += 1;
        if (ownerReads === 1)
          return Promise.resolve(ownershipResult(PERSON_OWNER));
        readStarted.resolve();
        return caseName === "unreadable then person" && ownerReads > 2
          ? next.promise
          : first.promise;
      });
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.start": (request) => {
          calls.starts.push(request);
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "give",
            method: "environment.move.start",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          statusReads += 1;
          return environmentStatusFixture({ move: null });
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await readStarted.promise;
      const notice =
        "No reply came back from the Traycer host, so this may or may not have gone through.";
      expect(await screen.findByText(notice)).toBeTruthy();
      expect(screen.queryByText("Giving this computer to Acme")).toBeNull();
      if (caseName === "closed") {
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      }
      await act(async () => {
        if (caseName === "unreadable then person")
          first.resolve({ kind: "network-error" });
        else first.resolve(ownershipResult(PERSON_OWNER));
        await first.promise;
      });
      if (caseName === "unreadable then person") {
        expect(screen.getByText(notice)).toBeTruthy();
        expect(
          screen
            .getByRole("button", { name: "Confirm at this computer" })
            .hasAttribute("disabled"),
        ).toBe(true);
        const now = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(now + 1000);
        await act(async () => {
          await section.queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes("environment.status"),
          });
        });
        await waitFor(() => expect(ownerReads).toBeGreaterThan(2));
        await act(async () => {
          next.resolve(ownershipResult(PERSON_OWNER));
          await next.promise;
        });
        clock.mockRestore();
      }
      if (caseName === "closed") {
        const queryKey = hostQueryKeys.method(
          "host-a",
          "environment.status",
          {},
        );
        await waitFor(() => {
          const query = section.queryClient.getQueryCache().find({ queryKey });
          expect(query).toBeDefined();
          expect(query?.isActive()).toBe(false);
        });
        section.unmount();
        expect(useHandedGivesStore.getState().gives).toHaveLength(0);
      } else {
        await waitFor(() =>
          expect(
            screen
              .getByRole("button", { name: "Confirm at this computer" })
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        expect(screen.queryByText(notice)).toBeNull();
        expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
        const beforeRetry = statusReads;
        fireEvent.click(
          screen.getByRole("button", { name: "Confirm at this computer" }),
        );
        await waitFor(() => expect(calls.stages).toHaveLength(2));
        await waitFor(() => expect(statusReads).toBeGreaterThan(beforeRetry));
        await waitFor(() =>
          expect(
            screen
              .getByRole("button", { name: "Confirm at this computer" })
              .hasAttribute("disabled"),
          ).toBe(false),
        );
        const afterSettlement = statusReads;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(6000);
        });
        expect(statusReads).toBe(afterSettlement);
      }
      expect(toasts.error).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
    },
  );

  it.each(["no attempt", "matching attempt"] as const)(
    "hands an unseen lost start to the watcher, then reads %s",
    async (firstStatus) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status: EnvironmentStatusResponseV13 | null = null;
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.start": (request) => {
          calls.starts.push(request);
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            message: "answer lost",
            requestId: "give",
            method: "environment.move.start",
            fatalDetails: null,
          });
        },
        "environment.status": () => {
          if (status === null) throw new Error("unreadable status");
          return status;
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(
        await screen.findByText(
          "No reply came back from the Traycer host, so this may or may not have gone through.",
        ),
      ).toBeTruthy();
      section.unmount();
      expect(useHandedGivesStore.getState().gives).toHaveLength(1);
      status =
        firstStatus === "no attempt"
          ? environmentStatusFixture({ move: null })
          : giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
      const statusRead = Promise.withResolvers<void>();
      const unsubscribe = section.queryClient
        .getQueryCache()
        .subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "success" &&
            event.query.queryHash ===
              hashKey(hostQueryKeys.method("host-a", "environment.status", {}))
          )
            statusRead.resolve();
        });
      render(
        <QueryClientProvider client={section.queryClient}>
          <HandedGiveEndings />
        </QueryClientProvider>,
      );
      await act(async () => {
        await statusRead.promise;
      });
      unsubscribe();
      if (firstStatus === "matching attempt") {
        expect(useHandedGivesStore.getState().gives).toHaveLength(1);
        status = environmentStatusFixture({ move: null });
        await act(async () => {
          await section.queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes("environment.status"),
          });
        });
        await waitFor(() =>
          expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
            "Giving this computer to Acme was not finished.",
          ),
        );
      }
      await waitFor(() =>
        expect(useHandedGivesStore.getState().gives).toHaveLength(0),
      );
      if (firstStatus === "no attempt")
        expect(toasts.error).not.toHaveBeenCalled();
      expect(toasts.success).not.toHaveBeenCalled();
      expect(toasts.info).not.toHaveBeenCalled();
      expect(toasts.warning).not.toHaveBeenCalled();
      expect(toasts.message).not.toHaveBeenCalled();
    },
  );

  it("hands a seen lost-start attempt to the watcher, which reports an unfinished give", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    section.unmount();
    status = environmentStatusFixture({ move: null });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledExactlyOnceWith(
        "Giving this computer to Acme was not finished.",
      ),
    );
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("uses ownership when a lost start has no matching attempt", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
      .mockResolvedValue(ownershipResult(TEAM_OWNER));
    await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        throw new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "answer lost",
          requestId: "give",
          method: "environment.move.start",
          fatalDetails: null,
        });
      },
      "environment.status": () => environmentStatusFixture({ move: null }),
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(mocks.auth.readHostOwnership.mock.calls.length).toBeGreaterThan(1);
    expect(screen.queryByText("answer lost")).toBeNull();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("keeps the receipt when a completed give is cleared from status", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const owner = Promise.withResolvers<HostOwnershipResult>();
    mocks.auth.readHostOwnership
      .mockResolvedValueOnce(ownershipResult(PERSON_OWNER))
      .mockImplementation(() => owner.promise);
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    const readsBeforeNull = mocks.auth.readHostOwnership.mock.calls.length;
    status = environmentStatusFixture({ move: null });
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    await waitFor(() =>
      expect(mocks.auth.readHostOwnership.mock.calls.length).toBeGreaterThan(
        readsBeforeNull,
      ),
    );
    await act(async () => {
      owner.resolve(ownershipResult(TEAM_OWNER));
      await owner.promise;
    });
    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(screen.queryByTestId("team-give-not-finished")).toBeNull();
    expect(toasts.error).not.toHaveBeenCalledWith(
      "Giving this computer to Acme was not finished.",
    );
  });

  it.each(["Escape", "X"])(
    "hides the plan refusal and closes by %s without cancelling the give",
    async (closeAction) => {
      mocks.auth.readHostOwnership.mockResolvedValue(
        ownershipResult(PERSON_OWNER),
      );
      const calls = giveCalls();
      const events: string[] = [];
      const refused = new HostRpcError({
        code: "E_MOVE_NOT_AWAITING",
        message: "No move is waiting for you to accept it.",
        requestId: "give-plan-not-awaiting",
        method: "environment.move.plan",
        fatalDetails: null,
      });
      const handlers: MockHandlerMap<HostRpcRegistry> = {
        ...giveHostHandlers(calls, events),
        "environment.move.plan": (request) => {
          events.push("plan");
          calls.plans.push(request);
          if (calls.starts.length > 0) throw refused;
          return GIVE_PLAN;
        },
        "environment.status": () => {
          events.push("status:running");
          return giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
        },
      };
      await openGive(handlers);
      installGiveAcceptanceTransport(() => true, events);

      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await waitFor(() => expect(calls.starts).toHaveLength(1));
      await waitFor(() => expect(calls.plans.length).toBeGreaterThan(1));

      expect(
        screen.getByTestId("team-computer-transfer-progress"),
      ).toBeTruthy();
      expect(screen.queryByText(refused.message)).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
      ).toBe(true);

      if (closeAction === "Escape") {
        fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
      }

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(calls.stages).toHaveLength(1);
      expect(calls.starts).toHaveLength(1);
      expect(events).not.toContain("stop");
    },
  );
});
