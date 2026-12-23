import { describe, expect, it } from "vitest";
import type {
  ChatAccessRefusalCode,
  ChatAccessUnavailableReason,
  ChatAccessVerdict,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import {
  closedInputForTask,
  closedInputFromAccessVerdict,
  type ClosedInputDecision,
} from "../chat-read-only-reason-context";

const VIEW_ON_LANE = {
  hostId: "host-a",
  onLaneHost: true,
} as const;

const VIEW_OFF_LANE = {
  hostId: "host-a",
  onLaneHost: false,
} as const;

const OPEN_INPUT: ClosedInputDecision = {
  closed: false,
  agent: false,
  reason: null,
};

describe("closedInputFromAccessVerdict", () => {
  it.each<{
    readonly label: string;
    readonly verdict: ChatAccessVerdict;
  }>([
    { label: "allowed", verdict: { kind: "allowed" } },
    { label: "pending", verdict: { kind: "pending" } },
    { label: "inapplicable", verdict: { kind: "inapplicable" } },
  ])("leaves the composer input slot open for $label", ({ verdict }) => {
    expect(closedInputFromAccessVerdict(verdict, VIEW_ON_LANE)).toEqual(
      OPEN_INPUT,
    );
    expect(closedInputFromAccessVerdict(verdict, VIEW_OFF_LANE)).toEqual(
      OPEN_INPUT,
    );
  });

  it.each<{
    readonly code: ChatAccessRefusalCode;
    readonly expectedOnLane: ClosedInputDecision;
    readonly expectedOffLane: ClosedInputDecision;
  }>([
    {
      code: "not-owner",
      expectedOnLane: OPEN_INPUT,
      expectedOffLane: OPEN_INPUT,
    },
    {
      code: "task-denied",
      expectedOnLane: OPEN_INPUT,
      expectedOffLane: OPEN_INPUT,
    },
    {
      code: "not-live-owner",
      expectedOnLane: OPEN_INPUT,
      expectedOffLane: OPEN_INPUT,
    },
    {
      code: "read-only-pool",
      expectedOnLane: OPEN_INPUT,
      expectedOffLane: OPEN_INPUT,
    },
    {
      code: "agent",
      expectedOnLane: { closed: true, agent: true, reason: null },
      expectedOffLane: { closed: true, agent: true, reason: null },
    },
    {
      code: "updating",
      expectedOnLane: { closed: true, agent: false, reason: "updating" },
      expectedOffLane: { closed: true, agent: false, reason: "updating" },
    },
    {
      code: "unchecked-unreachable",
      expectedOnLane: { closed: true, agent: false, reason: "unchecked" },
      expectedOffLane: {
        closed: true,
        agent: false,
        reason: "unchecked-elsewhere",
      },
    },
    {
      code: "unchecked-no-evidence",
      expectedOnLane: {
        closed: true,
        agent: false,
        reason: "unchecked-elsewhere",
      },
      expectedOffLane: {
        closed: true,
        agent: false,
        reason: "unchecked-elsewhere",
      },
    },
    {
      code: "unchecked-team",
      expectedOnLane: {
        closed: true,
        agent: false,
        reason: "unchecked-elsewhere",
      },
      expectedOffLane: {
        closed: true,
        agent: false,
        reason: "unchecked-elsewhere",
      },
    },
    {
      code: "set-aside",
      expectedOnLane: { closed: true, agent: false, reason: "set-aside" },
      expectedOffLane: { closed: true, agent: false, reason: "set-aside" },
    },
    {
      code: "conflict",
      expectedOnLane: { closed: true, agent: false, reason: "conflict" },
      expectedOffLane: { closed: true, agent: false, reason: "conflict" },
    },
  ])(
    "maps refused($code) both on and off the lane host",
    ({ code, expectedOnLane, expectedOffLane }) => {
      const verdict: ChatAccessVerdict = { kind: "refused", code };
      expect(closedInputFromAccessVerdict(verdict, VIEW_ON_LANE)).toEqual(
        expectedOnLane,
      );
      expect(closedInputFromAccessVerdict(verdict, VIEW_OFF_LANE)).toEqual(
        expectedOffLane,
      );
    },
  );

  it.each<{
    readonly reason: ChatAccessUnavailableReason;
    readonly expected: ClosedInputDecision;
  }>([
    {
      reason: "older-host",
      expected: { closed: true, agent: false, reason: { hostId: "host-a" } },
    },
    {
      reason: "task-role-unconfirmed",
      expected: { closed: true, agent: false, reason: "access-unconfirmed" },
    },
    {
      reason: "host-plane-unknown",
      expected: { closed: true, agent: false, reason: "access-unconfirmed" },
    },
    {
      reason: "read-error",
      expected: { closed: true, agent: false, reason: "access-unavailable" },
    },
    {
      reason: "missing-chat-facts",
      expected: { closed: true, agent: false, reason: "access-unavailable" },
    },
  ])("maps unavailable($reason)", ({ reason, expected }) => {
    const verdict: ChatAccessVerdict = { kind: "unavailable", reason };
    expect(closedInputFromAccessVerdict(verdict, VIEW_ON_LANE)).toEqual(
      expected,
    );
    expect(closedInputFromAccessVerdict(verdict, VIEW_OFF_LANE)).toEqual(
      expected,
    );
  });
});

describe("closedInputForTask", () => {
  it("closes an allowed chat with the task-moving reason while its task moves, and opens it once the move ends", () => {
    const allowed: ChatAccessVerdict = { kind: "allowed" };
    expect(closedInputForTask(true, allowed, VIEW_ON_LANE)).toEqual({
      closed: true,
      agent: false,
      reason: "task-moving",
    });
    expect(closedInputForTask(false, allowed, VIEW_ON_LANE)).toEqual(
      OPEN_INPUT,
    );
  });
});
