import { requireTeamHostClient } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  PAGE_ROWS,
  installLongListPage,
  longListWorld,
  hostOf,
  mountPanel,
  advanceUntil,
  rowOf,
  stateOf,
  listRowWith,
} from "./sandboxes-long-list-fixture";
import { expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import * as account from "@/components/sandbox-setup/sandbox-setup-account";

installLongListPage();
it("reads the failed Mac's log on its own host from the live Sandboxes list", async () => {
  const world = longListWorld(PAGE_ROWS, 0);
  const identity = createRequestContextFixture({ origin: "renderer" }).identity;
  requireTeamHostClient().setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      identity: { ...identity, userId: "u1" },
    }),
  );
  listRowWith(world, 0, { os: "macos" });
  const hostId = hostOf(0);
  const attemptId = "7ee6a017-86f7-4dd1-a092-bdcd4125e897";
  recordNegotiatedHostMethods(hostId, [
    "environment.status",
    "host.status",
    "environment.setup.attempts",
    "environment.setup.log",
  ]);
  world.state.setupAttempts = [
    {
      attemptId,
      itemRevision: 7,
      startedAt: Date.now() - 1000,
      endedAt: Date.now(),
      result: "failed",
      sandboxSetup: { trigger: "approval", startNumber: 1 },
      trigger: "change",
      stageReached: "running",
      exitStatus: 1,
      scriptHash: "a".repeat(64),
    },
  ];
  const settings = vi
    .spyOn(account, "readSandboxSetupSettings")
    .mockResolvedValue({
      setup: { enabled: true, turnOnCount: 0 },
      canEdit: false,
      waiting: [],
      history: [],
      running: null,
      approved: {
        versionId: "c03a2ec2-8c6d-4e7b-93f1-99517a117143",
        approvalNumber: 7,
        approvedAt: new Date(Date.now() - 10000).toISOString(),
        approver: null,
        repositories: [],
        script: null,
      },
    });
  await mountPanel(world);
  await advanceUntil(() => stateOf(0) === "Awake · Setup failed");
  expect(settings).toHaveBeenCalledWith(expect.anything(), {
    environmentId: "env-acme",
    os: "macos",
  });
  const calls = world.harness.messenger.calls;
  expect(
    calls
      .filter((c) => c.method === "environment.setup.attempts")
      .map((c) => c.authority.endpoint.hostId),
  ).toEqual([hostId]);
  expect(calls.some((c) => c.method === "environment.setup.log")).toBe(false);
  const row = within(rowOf(0));
  expect(
    row.getByTestId("sandboxes-row-dot").classList.contains("bg-warning"),
  ).toBe(true);
  expect(row.queryByText("Setup")).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "box-0" }));
  await advanceUntil(
    () => row.queryByTestId("sandboxes-row-quick-look") !== null,
  );
  const facts = within(row.getByTestId("sandboxes-row-quick-look"));
  expect(facts.getByText("Setup").tagName).toBe("DT");
  expect(facts.getByText(/The setup saved .* failed here at/).tagName).toBe(
    "DD",
  );
  expect(row.queryByText("Ask the bot to fix")).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "Log" }));
  await advanceUntil(() => screen.queryByText("only this run") !== null);
  const call = calls.find((c) => c.method === "environment.setup.log");
  expect(call?.authority.endpoint.hostId).toBe(hostId);
  expect(call?.params).toEqual({
    attemptId,
    environmentId: "env-acme",
    before: null,
  });
});
