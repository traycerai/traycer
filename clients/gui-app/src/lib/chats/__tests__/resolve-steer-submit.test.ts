import { describe, expect, it } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  resolveSubmitDeliveryPolicy,
  steerHintIsActive,
  type ChatComposerSubmitSource,
} from "@/lib/chats/resolve-steer-submit";

/**
 * Exhaustive unit coverage of the pure Cmd+Enter submit-path resolution
 * (decision 1, 4, 5, 13, 17) and the matching discovery-hint gate (decisions 8, 9).
 *
 * Policy is NOT harness-capability-gated, but IS protocol-gated: mod-enter +
 * running + steerEnabled + steerProtocolSupported (chat.subscribe minor>=5) →
 * `"after_safe_point"`. A new renderer on a <=1.4 host must not speak
 * after_safe_point. Capability still gates discovery hints only.
 */

const SOURCES: readonly ChatComposerSubmitSource[] = ["enter", "mod-enter"];

const ACTIVE_TURN_STATUSES: ReadonlyArray<ChatActiveTurn["status"] | null> = [
  null,
  "starting",
  "running",
  "stopping",
  "completed",
  "stopped",
  "interrupted",
  "errored",
];

const BOOLS: readonly boolean[] = [false, true];

function isSteerPolicyCase(input: {
  readonly source: ChatComposerSubmitSource;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly steerEnabled: boolean;
  readonly steerProtocolSupported: boolean;
}): boolean {
  return (
    input.source === "mod-enter" &&
    input.activeTurnStatus === "running" &&
    input.steerEnabled &&
    input.steerProtocolSupported
  );
}

describe("resolveSubmitDeliveryPolicy", () => {
  it("returns after_safe_point only for mod-enter while a turn is running, opt-out on, and protocol supports steer", () => {
    for (const source of SOURCES) {
      for (const activeTurnStatus of ACTIVE_TURN_STATUSES) {
        for (const steerEnabled of BOOLS) {
          for (const steerProtocolSupported of BOOLS) {
            const expected = isSteerPolicyCase({
              source,
              activeTurnStatus,
              steerEnabled,
              steerProtocolSupported,
            })
              ? "after_safe_point"
              : "auto";
            expect(
              resolveSubmitDeliveryPolicy({
                source,
                activeTurnStatus,
                steerEnabled,
                steerProtocolSupported,
              }),
              `source=${source} status=${String(activeTurnStatus)} enabled=${String(steerEnabled)} protocol=${String(steerProtocolSupported)}`,
            ).toBe(expected);
          }
        }
      }
    }
  });

  it("pins the positive case and the common silent fallbacks", () => {
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: "running",
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe("after_safe_point");

    // Plain Enter never steers (decision 1).
    expect(
      resolveSubmitDeliveryPolicy({
        source: "enter",
        activeTurnStatus: "running",
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe("auto");

    // Idle Mod-Enter is a plain submit alias (decision 4).
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: null,
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe("auto");

    // Opt-out reverts Cmd+Enter to the Enter alias (decision 17).
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: "running",
        steerEnabled: false,
        steerProtocolSupported: true,
      }),
    ).toBe("auto");

    // Stopping is not steerable at the policy layer (decision 13).
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: "stopping",
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe("auto");
  });

  it("still yields after_safe_point on an unsupported harness when protocol supports steer", () => {
    // Harness capability is deliberately not an argument - the renderer keeps
    // the steer intent so the host can end the turn at the gap between steps
    // and run the message next, instead of erasing it into plain auto.
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: "running",
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe("after_safe_point");
  });

  it("degrades Mod-Enter to auto when the negotiated protocol is pre-1.5 (F1)", () => {
    // 1.5 client / 1.4 host: never speak after_safe_point on the wire.
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: "running",
        steerEnabled: true,
        steerProtocolSupported: false,
      }),
    ).toBe("auto");
    expect(
      resolveSubmitDeliveryPolicy({
        source: "mod-enter",
        activeTurnStatus: "running",
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe("after_safe_point");
  });
});

describe("steerHintIsActive", () => {
  it("is true only when the protocol and harness support an enabled running turn", () => {
    for (const activeTurnStatus of ACTIVE_TURN_STATUSES) {
      for (const steerCapable of BOOLS) {
        for (const steerEnabled of BOOLS) {
          for (const steerProtocolSupported of BOOLS) {
            const expected =
              steerEnabled &&
              steerProtocolSupported &&
              activeTurnStatus === "running" &&
              steerCapable;
            expect(
              steerHintIsActive({
                activeTurnStatus,
                steerCapable,
                steerEnabled,
                steerProtocolSupported,
              }),
              `status=${String(activeTurnStatus)} capable=${String(steerCapable)} enabled=${String(steerEnabled)} protocol=${String(steerProtocolSupported)}`,
            ).toBe(expected);
          }
        }
      }
    }
  });

  it("does not depend on submit source - capability gates hints only", () => {
    expect(
      steerHintIsActive({
        activeTurnStatus: "running",
        steerCapable: true,
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe(true);
    expect(
      steerHintIsActive({
        activeTurnStatus: "running",
        steerCapable: false,
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe(false);
    expect(
      steerHintIsActive({
        activeTurnStatus: null,
        steerCapable: true,
        steerEnabled: true,
        steerProtocolSupported: true,
      }),
    ).toBe(false);
  });
});

describe("resolveSubmitDeliveryPolicy in a chat that steers by default", () => {
  const STEERED: ReadonlyArray<ChatActiveTurn["status"]> = [
    "running",
    "starting",
  ];
  const NOT_STEERED: ReadonlyArray<ChatActiveTurn["status"] | null> = [
    null,
    "stopping",
    "completed",
    "stopped",
    "interrupted",
    "errored",
  ];

  it.each(SOURCES)(
    "steers a send from %s into a running or starting turn",
    (source) => {
      for (const activeTurnStatus of STEERED) {
        expect(
          resolveSubmitDeliveryPolicy({
            source,
            activeTurnStatus,
            steerEnabled: true,
            steerProtocolSupported: true,
            steerByDefault: true,
          }),
          `status=${activeTurnStatus}`,
        ).toBe("after_safe_point");
      }
    },
  );

  it.each(SOURCES)(
    "sends %s as auto when no turn is running, or it is stopping or over",
    (source) => {
      for (const activeTurnStatus of NOT_STEERED) {
        expect(
          resolveSubmitDeliveryPolicy({
            source,
            activeTurnStatus,
            steerEnabled: true,
            steerProtocolSupported: true,
            steerByDefault: true,
          }),
          `status=${String(activeTurnStatus)}`,
        ).toBe("auto");
      }
    },
  );

  it.each(SOURCES)(
    "sends %s as auto when the host's protocol does not speak the steer",
    (source) => {
      for (const activeTurnStatus of STEERED) {
        expect(
          resolveSubmitDeliveryPolicy({
            source,
            activeTurnStatus,
            steerEnabled: true,
            steerProtocolSupported: false,
            steerByDefault: true,
          }),
        ).toBe("auto");
      }
    },
  );

  it.each(SOURCES)(
    "does not read the stored Mod-Enter preference for %s",
    (source) => {
      expect(
        resolveSubmitDeliveryPolicy({
          source,
          activeTurnStatus: "running",
          steerEnabled: false,
          steerProtocolSupported: true,
          steerByDefault: true,
        }),
      ).toBe("after_safe_point");
    },
  );

  it("is exactly the old rule when the flag is false or absent", () => {
    for (const source of SOURCES) {
      for (const activeTurnStatus of ACTIVE_TURN_STATUSES) {
        for (const steerEnabled of BOOLS) {
          for (const steerProtocolSupported of BOOLS) {
            const base = {
              source,
              activeTurnStatus,
              steerEnabled,
              steerProtocolSupported,
            };
            const old = resolveSubmitDeliveryPolicy(base);
            expect(
              resolveSubmitDeliveryPolicy({ ...base, steerByDefault: false }),
            ).toBe(old);
          }
        }
      }
    }
  });
});

describe("steerHintIsActive in a chat that steers by default", () => {
  it("is never active: there is no queue to tell a steer apart from", () => {
    for (const activeTurnStatus of ACTIVE_TURN_STATUSES) {
      for (const steerCapable of BOOLS) {
        for (const steerEnabled of BOOLS) {
          expect(
            steerHintIsActive({
              activeTurnStatus,
              steerCapable,
              steerEnabled,
              steerProtocolSupported: true,
              steerByDefault: true,
            }),
          ).toBe(false);
        }
      }
    }
  });

  it("is unchanged when the flag is false", () => {
    expect(
      steerHintIsActive({
        activeTurnStatus: "running",
        steerCapable: true,
        steerEnabled: true,
        steerProtocolSupported: true,
        steerByDefault: false,
      }),
    ).toBe(true);
  });
});
