import { expect, it } from "vitest";
import {
  sandboxCostFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { headerCost } from "../rates";

const NOW = new Date(2026, 10, 20, 12).getTime();
const PERSONAL: SandboxPageConfiguration = { kind: "personal" };
const TEAM: SandboxPageConfiguration = {
  kind: "team",
  teamId: "team-1",
  teamName: "Acme",
  environmentId: "env-1",
};
const HOUR = 3_600_000;
const charged = (currentRateMillicreditsPerHour: number) =>
  sandboxCostFixture({
    currentRateMillicreditsPerHour,
    segments: [
      {
        state: "awake",
        fromAt: NOW - HOUR,
        toAt: NOW,
        millicredits: 25_000,
      },
    ],
  });
const row = (change: Partial<SandboxSummary>) => sandboxSummaryFixture(change);

it("states what one's own sandbox costs now and has cost today", () => {
  const { rate, today } = headerCost(row({}), PERSONAL, charged(12_000), NOW);
  expect(rate).toMatch(/^\$[\d.]+ an hour$/);
  expect(today).toMatch(/^\$[\d.]+ today$/);
  expect(headerCost(row({}), PERSONAL, charged(0), NOW).rate).toBe(
    "Not billing",
  );
});

it("shows a team's sandbox its rate, never the person's own charges", () => {
  expect(headerCost(row({}), TEAM, charged(0), NOW)).toEqual({
    rate: headerCost(row({}), PERSONAL, null, NOW).rate,
    today: null,
  });
});

it("calls only one's own unpriced Automations free", () => {
  const pod = row({ kind: "automation", priceMcPerHour: null });
  expect(headerCost(pod, PERSONAL, charged(0), NOW)).toEqual({
    rate: "Free",
    today: "Free today",
  });
  expect(headerCost(pod, PERSONAL, null, NOW).today).toBeNull();
  expect(headerCost(pod, TEAM, null, NOW).rate).toBeNull();
  expect(headerCost(pod, null, charged(0), NOW)).toEqual({
    rate: null,
    today: null,
  });
});

it("says nothing it cannot know without the charges", () => {
  const rateOf = (change: Partial<SandboxSummary>) =>
    headerCost(row(change), PERSONAL, null, NOW).rate;
  expect(rateOf({ state: "suspending" })).toBeNull();
  expect(rateOf({ state: "failed" })).toBe("Not billing");
  expect(rateOf({ frozen: true })).toBe("Not billing");
});
