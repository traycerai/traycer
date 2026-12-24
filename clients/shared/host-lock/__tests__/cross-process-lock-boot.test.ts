import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readLinuxBootId } from "@traycer/protocol/config/boot-id";
import { formatLinuxProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import {
  lockHolderLivenessGivenPublisher,
  type LockMetadata,
} from "../cross-process-lock";
import type { ProcessIdentityVerdict } from "../process-identity";

/** This test's own process group: a number that is certainly alive now. */
function liveProcessGroupId(): number {
  const stat = readFileSync("/proc/self/stat", "utf8");
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]);
}

function holderOfBoot(
  bootId: string,
  extra: Pick<
    LockMetadata,
    "supervisedProcessGroupId" | "retainOnPublisherDeath"
  >,
): LockMetadata {
  return {
    pid: 4242,
    reason: "test-holder",
    startedAt: "2026-01-01T00:00:00.000Z",
    hostname: null,
    token: "token-1",
    processStartedAtMs: null,
    processStartIdentity: formatLinuxProcessStartIdentity(bootId, 100),
    ...extra,
  };
}

function thisBoot(): string {
  const bootId = readLinuxBootId();
  if (bootId === null) throw new Error("this Linux has no readable boot id");
  return bootId;
}

describe.skipIf(process.platform !== "linux")(
  "a lock whose holder names a boot",
  () => {
    it.each<[string, ProcessIdentityVerdict]>([
      ["a dead", "dead"],
      ["an unclear", "indeterminate"],
    ])(
      "is dead after another boot, with %s publisher, whatever it kept the lock by",
      (_label, publisher) => {
        for (const extra of [
          {},
          { supervisedProcessGroupId: liveProcessGroupId() },
          { retainOnPublisherDeath: true },
        ]) {
          expect(
            lockHolderLivenessGivenPublisher(
              holderOfBoot("an-earlier-boot", extra),
              publisher,
            ),
          ).toBe("dead");
        }
      },
    );

    it("is judged by its publisher and what it supervises in this boot", () => {
      const judge = (
        extra: Parameters<typeof holderOfBoot>[1],
      ): ProcessIdentityVerdict =>
        lockHolderLivenessGivenPublisher(
          holderOfBoot(thisBoot(), extra),
          "dead",
        );

      expect(judge({})).toBe("dead");
      expect(judge({ supervisedProcessGroupId: liveProcessGroupId() })).toBe(
        "alive-same",
      );
      expect(judge({ retainOnPublisherDeath: true })).toBe("indeterminate");
    });
  },
);
