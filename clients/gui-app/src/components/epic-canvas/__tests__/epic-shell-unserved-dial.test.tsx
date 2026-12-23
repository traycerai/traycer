import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { fakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  advance,
  FIRST_TASK,
  NO_COMPUTERS,
  SECOND_TASK,
  servedTasksLoseTheirPoolFloor,
  signInAs,
  signOut,
  useCloudRefusalHooks,
} from "./epic-shell-cloud-refusal-fixture";

const POOL_KEEPS_MISSING_THE_FLOOR = (dial: number): string =>
  dial === 0 ? "complete" : "no-floor";

describe("the pool dial an unserved card waits on", () => {
  useCloudRefusalHooks();

  it("stops dialing once the task has moved away and failed there", async () => {
    const computer = {
      hostId: "host-a",
      kind: "remote",
      teamOwned: false,
      route: "relay",
    } as const;
    const transports = fakeDurableStreamTransports();
    const openTransport = transports.opener;
    transports.opener = (hostId) => {
      const transport = openTransport(hostId);
      if (hostId === computer.hostId)
        transport.wsStreamClient.getMethodSupport = () => "supported";
      return transport;
    };
    const { authority, endpoint, attempts, presentation } =
      await servedTasksLoseTheirPoolFloor(
        POOL_KEEPS_MISSING_THE_FLOOR,
        { computers: [computer] },
        [FIRST_TASK],
      );
    act(() => {
      authority.connectComputer(computer.hostId);
      authority.finishReturnDamping();
    });
    await waitFor(() =>
      expect(presentation()).toMatchObject({
        kind: "establishing",
        targetHostId: computer.hostId,
      }),
    );
    await advance(30_000);
    await waitFor(() =>
      expect(presentation()).toMatchObject({
        kind: "failed",
        targetHostId: computer.hostId,
      }),
    );
    const attemptsAtFailure = attempts.count;
    const socketsAtFailure = endpoint.sockets.length;
    await advance(120_000);
    expect(attempts.count).toBe(attemptsAtFailure);
    expect(endpoint.sockets.length).toBe(socketsAtFailure);
  });

  it("stops dialing when the account changes, and dials nothing as the new one", async () => {
    const { endpoint, attempts } = await servedTasksLoseTheirPoolFloor(
      POOL_KEEPS_MISSING_THE_FLOOR,
      NO_COMPUTERS,
      [FIRST_TASK],
    );
    await advance(1_500);
    expect(attempts.count).toBeGreaterThan(0);
    act(() => {
      signOut();
      signInAs("another-test-user");
    });
    const attemptsAtSwitch = attempts.count;
    const socketsAtSwitch = endpoint.sockets.length;
    await advance(120_000);
    expect(attempts.count).toBe(attemptsAtSwitch);
    expect(endpoint.sockets.length).toBe(socketsAtSwitch);
  });

  it("stops dialing for a hidden task when the account changes", async () => {
    const { attempts, hide } = await servedTasksLoseTheirPoolFloor(
      POOL_KEEPS_MISSING_THE_FLOOR,
      NO_COMPUTERS,
      [FIRST_TASK],
    );
    await advance(1_500);
    expect(attempts.count).toBeGreaterThan(0);
    act(() => hide());
    act(() => {
      signOut();
      signInAs("another-test-user");
    });
    const attemptsAtSwitch = attempts.count;
    await advance(120_000);
    expect(attempts.count).toBe(attemptsAtSwitch);
  });

  it("makes one dial per rung however many cards wait", async () => {
    const { attempts } = await servedTasksLoseTheirPoolFloor(
      POOL_KEEPS_MISSING_THE_FLOOR,
      NO_COMPUTERS,
      [FIRST_TASK, SECOND_TASK],
    );
    expect(attempts.count).toBe(0);
    await advance(1_500);
    expect(attempts.count).toBe(1);
    await advance(2_500);
    expect(attempts.count).toBe(2);
    await advance(2_500);
    expect(attempts.count).toBe(2);
  });
});
