import { screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  TestRunner,
  vi,
} from "vitest";

// The setup file `test-element-wait.ts`, through the waits every test calls.

const SHORT_TEST_MS = 2_500;
const BEFORE_TEST_TIMEOUT_MS = 100;
const TIMER_ROUNDING_MS = 5;
const HOOK_MS = 10_000;

/** Holds the thread, as a garbage collection does. */
function standStill(ms: number): void {
  const until = Date.now() + ms;
  while (Date.now() < until);
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("a Testing Library wait that names no timeout", () => {
  it("sees an arrival that was due while the worker stood still for over a second", async () => {
    let arrived = false;
    const waiting = waitFor(() => {
      expect(arrived).toBe(true);
    });
    setTimeout(() => {
      setTimeout(() => {
        arrived = true;
      }, 5);
    }, 5);
    standStill(1_200);
    await waiting;
  });

  it("lasts as long in a test that fakes the date alone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const finding = screen.findByText("Arrived");
    setTimeout(() => {
      document.body.append("Arrived");
    }, 1_200);
    expect(await finding).toBe(document.body);
  });

  it("keeps its one second on a fake clock", async () => {
    vi.useFakeTimers();
    let ended = false;
    const rejected = expect(
      waitFor(
        () => {
          throw new Error("not yet");
        },
        {
          onTimeout: (error) => {
            ended = true;
            return error;
          },
        },
      ),
    ).rejects.toThrow("not yet");
    await vi.advanceTimersByTimeAsync(999);
    expect(ended).toBe(false);
    await vi.advanceTimersByTimeAsync(10);
    expect(ended).toBe(true);
    await rejected;
  });

  it("holds for `findBy` too", async () => {
    const finding = screen.findByText("Arrived");
    setTimeout(() => {
      document.body.append("Arrived");
    }, 1_200);
    expect(await finding).toBe(document.body);
  });

  describe("with nothing arriving", () => {
    let message = "";
    let afterMs = 0;
    beforeEach(async () => {
      const error: unknown = await waitFor(() => {
        throw new Error("not yet");
      }).catch((reason: unknown) => reason);
      message = error instanceof Error ? error.message : String(error);
      const startTime = TestRunner.getCurrentTest()?.result?.startTime;
      afterMs = Date.now() - (startTime ?? Number.NaN);
    }, HOOK_MS);

    it(
      "fails with its own error just before its test's limit",
      () => {
        expect(message).toContain("not yet");
        expect(afterMs).toBeGreaterThanOrEqual(
          SHORT_TEST_MS - BEFORE_TEST_TIMEOUT_MS - TIMER_ROUNDING_MS,
        );
      },
      SHORT_TEST_MS,
    );
  });
});

it("keeps a timeout the wait names", async () => {
  let laterTimerRan = false;
  let endedBeforeLaterTimer = false;
  const rejected = expect(
    waitFor(
      () => {
        throw new Error("not yet");
      },
      {
        timeout: 100,
        onTimeout: (error) => {
          endedBeforeLaterTimer = !laterTimerRan;
          return error;
        },
      },
    ),
  ).rejects.toThrow("not yet");
  // Set after the wait's own timer, so no pause can make it due first.
  setTimeout(() => {
    laterTimerRan = true;
  }, 500);
  await rejected;
  expect(endedBeforeLaterTimer).toBe(true);
});
