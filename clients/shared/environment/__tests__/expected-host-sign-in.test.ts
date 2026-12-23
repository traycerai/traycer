import { describe, expect, it, vi } from "vitest";
import {
  writeForExpectedHost,
  WriteSignInEndedError,
  type ExpectedHost,
} from "../expected-host";

const TARGET_ENVIRONMENT = "environment-1";

interface Held {
  readonly host: ExpectedHost;
  readonly reads: () => number;
  readonly releaseRead: () => void;
}

/** A host whose environment read is held until released, answering the written environment. */
function heldHost(): Held {
  let release: () => void = () => undefined;
  let reads = 0;
  return {
    host: {
      hostId: "host-1",
      readEnvironmentId: () => {
        reads += 1;
        return new Promise((resolve) => {
          release = () => resolve(TARGET_ENVIRONMENT);
        });
      },
    },
    reads: () => reads,
    releaseRead: () => release(),
  };
}

const refusedFirst = (answer: "not-bound" | "ok") => answer === "not-bound";

describe("writeForExpectedHost on a sign-in that ends", () => {
  it("never reads the host once the sign-in ended after the first write was refused", async () => {
    let current = true;
    const reads = vi.fn(() => Promise.resolve(TARGET_ENVIRONMENT));
    const host: ExpectedHost = { hostId: "host-1", readEnvironmentId: reads };
    const write = vi.fn(() => {
      current = false;
      return Promise.resolve("not-bound" as const);
    });

    await expect(
      writeForExpectedHost(
        { environmentId: TARGET_ENVIRONMENT, expectedHost: host },
        write,
        refusedFirst,
        () => current,
      ),
    ).rejects.toBeInstanceOf(WriteSignInEndedError);
    expect(reads).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("never sends the retry write once the sign-in ended while the host read was held", async () => {
    let current = true;
    const held = heldHost();
    const write = vi.fn(() => Promise.resolve("not-bound" as const));

    const pending = writeForExpectedHost(
      { environmentId: TARGET_ENVIRONMENT, expectedHost: held.host },
      write,
      refusedFirst,
      () => current,
    );
    await vi.waitFor(() => expect(held.reads()).toBe(1));
    current = false;
    held.releaseRead();

    await expect(pending).rejects.toBeInstanceOf(WriteSignInEndedError);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("sends the retry write when the sign-in is still current after the read", async () => {
    const held = heldHost();
    const write = vi
      .fn<(hostId: string | null) => Promise<"not-bound" | "ok">>()
      .mockResolvedValueOnce("not-bound")
      .mockResolvedValueOnce("ok");

    const pending = writeForExpectedHost(
      { environmentId: TARGET_ENVIRONMENT, expectedHost: held.host },
      write,
      refusedFirst,
      () => true,
    );
    await vi.waitFor(() => expect(held.reads()).toBe(1));
    held.releaseRead();

    await expect(pending).resolves.toBe("ok");
    expect(write).toHaveBeenCalledTimes(2);
  });
});
