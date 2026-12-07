import {
  mocks,
  toasts,
  mountSection,
  openGive,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { HostTransportFailureError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { EnvironmentMoveOutcomeAnswer } from "@traycer/protocol/host/environment/move-contracts";
import {
  setTeamEnvironmentCloudOverride,
  teamHostBoundary,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_TARGET,
  GIVE_TEAM_ID,
  giveMoveStatus,
  giveStageFixture,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_STAGE,
  PERSON_OWNER,
  TEAM,
  TEAM_OWNER,
  giveCalls,
  giveHostHandlers,
  giveNegotiatedHostMethods,
  installGiveAcceptanceTransport,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";
import { HandedGiveEndings } from "@/components/settings/move/handed-give-endings";

describe("the window that started a give", () => {
  it.each(["refused", "plan_changed", "not_found", "needs_person"] as const)(
    "handles a later observed give after its press answers %s",
    async (answer) => {
      const calls = giveCalls();
      const events: string[] = [];
      let status = environmentStatusFixture({ move: null });
      const statusRead = Promise.withResolvers<void>();
      const section = await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.stage": (request) => {
          calls.stages.push(request);
          // A stage from another computer is not the plan the person accepted.
          return answer === "plan_changed"
            ? giveStageFixture({
                hostId: "host-b",
                environmentId: TEAM.environmentId,
                teamId: GIVE_TEAM_ID,
              })
            : GIVE_STAGE;
        },
        "environment.move.start": (request) => {
          calls.starts.push(request);
          if (answer === "not_found")
            return { state: "not_found", attemptId: GIVE_ATTEMPT_ID };
          return {
            state: "needs_person",
            reason: "consumed",
            attemptId: GIVE_ATTEMPT_ID,
            acceptanceId: GIVE_ACCEPTANCE_ID,
          };
        },
        "environment.status": () => {
          if (status.move?.state === "running") statusRead.resolve();
          return status;
        },
      });
      if (answer === "refused") {
        const auth = teamHostBoundary.auth;
        if (auth === null) throw new Error("missing auth fixture");
        const cloud = auth.environmentCloud();
        setTeamEnvironmentCloudOverride({
          ...cloud,
          transport: async (request) => {
            if (new URL(request.url).pathname.endsWith("/move-acceptances"))
              return {
                status: 409,
                text: JSON.stringify({ code: "operation_acceptance_invalid" }),
              };
            return cloud.transport(request);
          },
        });
      } else installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      expect(await screen.findByTestId("team-give-not-finished")).toBeTruthy();
      expect(calls.starts).toHaveLength(
        answer === "not_found" || answer === "needs_person" ? 1 : 0,
      );
      await waitFor(() =>
        expect(
          screen
            .getByRole("button", { name: "Confirm at this computer" })
            .hasAttribute("disabled"),
        ).toBe(false),
      );
      status = giveMoveStatus(
        "running",
        "eaee4d87-f302-43b0-bbde-3bb23d3818fd",
        GIVE_TARGET,
      );
      mocks.state.status = status;
      act(() => section.setHostUsable(true));
      await act(async () => {
        await section.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.status"),
        });
        await statusRead.promise;
      });
      if (answer === "needs_person" || answer === "not_found") {
        expect(screen.getByRole("dialog").textContent).toContain(
          "Use Mac mini for Acme?",
        );
        expect(screen.getByTestId("team-give-not-finished")).toBeTruthy();
        expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
      } else {
        expect(
          (await screen.findByTestId("give-under-way-dialog")).textContent,
        ).toContain("Giving Mac mini to Acme");
      }
    },
  );

  it("shows the under-way dialog after its own start failed and a give to its team shows", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    let status = environmentStatusFixture({ move: null });
    const statusRead = Promise.withResolvers<void>();
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.stage": (request) => {
        calls.stages.push(request);
        throw new Error("stage refused");
      },
      "environment.status": () => {
        if (status.move?.state === "running") statusRead.resolve();
        return status;
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    expect(await screen.findByText("stage refused")).toBeTruthy();
    const confirm = screen.getByRole("button", {
      name: "Confirm at this computer",
    });
    await waitFor(() => expect(confirm.hasAttribute("disabled")).toBe(false));
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
      await statusRead.promise;
    });
    expect(
      (await screen.findByTestId("give-under-way-dialog")).textContent,
    ).toContain("Giving Mac mini to Acme");
    expect(screen.queryByText("stage refused")).toBeNull();
  });

  it("shows the under-way dialog after a lost start is known not to have begun", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const ownerRead = Promise.withResolvers<HostOwnershipResult>();
    const readStarted = Promise.withResolvers<void>();
    let ownerReads = 0;
    mocks.auth.readHostOwnership.mockImplementation(() => {
      ownerReads += 1;
      if (ownerReads === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readStarted.resolve();
      return ownerRead.promise;
    });
    let status = environmentStatusFixture({ move: null });
    const runningRead = Promise.withResolvers<void>();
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
        if (status.move?.state === "running") runningRead.resolve();
        return status;
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await readStarted.promise;
    await act(async () => {
      ownerRead.resolve(ownershipResult(PERSON_OWNER));
      await ownerRead.promise;
    });
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
      await runningRead.promise;
    });
    expect(
      (await screen.findByTestId("give-under-way-dialog")).textContent,
    ).toContain("Giving Mac mini to Acme");
  });

  it("keeps its own dialog when running status arrives before the start answer", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    let status = environmentStatusFixture({ move: null });
    const section = await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        calls.starts.push(request);
        return start.promise;
      },
      "environment.status": () => status,
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await waitFor(() => expect(calls.starts).toHaveLength(1));
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Use Mac mini for Acme?",
    );
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
    await act(async () => {
      start.resolve({
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await start.promise;
    });
    expect(
      await screen.findByTestId("team-computer-transfer-progress"),
    ).toBeTruthy();
    expect(screen.queryByTestId("give-under-way-dialog")).toBeNull();
  });
});

describe("a give observed in another window", () => {
  it("keeps its dialog while the computer restarts and shows done on return", async () => {
    const calls = giveCalls();
    let status = environmentStatusFixture({ move: null });
    const section = await openGive({
      ...giveHostHandlers(calls, []),
      "environment.status": () => status,
    });
    status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    mocks.state.status = status;
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(await screen.findByTestId("give-under-way-dialog")).toBeTruthy();
    act(() => section.setHostUsable(false));
    expect(screen.getByTestId("give-under-way-dialog")).toBeTruthy();
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    status = giveMoveStatus("done", GIVE_ATTEMPT_ID, GIVE_TARGET);
    act(() => section.setHostUsable(true));
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(await screen.findByText("Mac mini belongs to Acme")).toBeTruthy();
    expect(calls.starts).toEqual([]);
  });

  it("finishes an unmounted observed give silently when given", async () => {
    giveNegotiatedHostMethods();
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const calls = giveCalls();
    const read = Promise.withResolvers<void>();
    mocks.state.status = status;
    const section = mountSection("personal", {
      owner: PERSON_OWNER,
      isLocalMachine: true,
      handlers: {
        ...giveHostHandlers(calls, []),
        "environment.status": () => {
          read.resolve();
          return status;
        },
      },
    });
    await screen.findByText("Giving this computer to Acme");
    await read.promise;
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    status = environmentStatusFixture({ move: null });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(calls.starts).toEqual([]);
  });
});
