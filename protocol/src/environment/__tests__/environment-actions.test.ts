import { describe, expect, it } from "vitest";
import {
  environmentCreatePreviewSchema,
  environmentCreateSchema,
  environmentInvitationSchema,
  rosterChangeSchema,
  rosterConfirmationSchema,
} from "../operation-codecs";
import {
  connectorInventorySchema,
  connectorScopeChangeSchema,
  connectorSetupSchema,
  scopedReplacementSchema,
  settingCommitRequestSchema,
  settingPreviewRequestSchema,
  monthlyTotalsSchema,
  workContextSchema,
  workStartSchema,
} from "../settings-codecs";
import { targetedOperationSchema } from "../multi-environment";
import { scopedBytes } from "./environment-operations-fixtures";
import { actionBytes } from "./environment-actions-fixtures";

describe("environment action contracts", () => {
  it("keeps the operation being undone through settings preview and commit", () => {
    const { request, previewRef } = scopedReplacementSchema.parse(
      JSON.parse(actionBytes.replacement),
    );
    const preview = {
      ...request,
      action: "share",
      inverseOf: "prior-operation",
    };
    const parsed = settingPreviewRequestSchema.parse(preview);
    expect(parsed).toEqual(preview);
    const commit = { ...parsed, previewRef };
    expect(settingCommitRequestSchema.parse(commit)).toEqual(commit);
    expect(
      settingPreviewRequestSchema.safeParse({ ...preview, inverseOf: "" })
        .success,
    ).toBe(false);
    expect(
      settingCommitRequestSchema.safeParse({ ...commit, inverseOf: "" })
        .success,
    ).toBe(false);
  });

  it("accepts a receipt-only replacement inverse and rejects a value or sign-in authorization", () => {
    const { request, previewRef } = scopedReplacementSchema.parse(
      JSON.parse(actionBytes.replacement),
    );
    const commit = {
      ...request,
      action: "replace",
      inverseOf: "prior-operation",
      previewRef,
    };
    expect(settingCommitRequestSchema.parse(commit)).toEqual(commit);
    expect(
      settingCommitRequestSchema.safeParse({
        ...commit,
        kind: "variable",
        value: "text",
      }).success,
    ).toBe(false);
    expect(
      settingCommitRequestSchema.safeParse({
        ...commit,
        signInAuthorization: {
          attemptId: "00000000-0000-4000-8000-000000000001",
          authorizationId: "00000000-0000-4000-8000-000000000002",
        },
      }).success,
    ).toBe(false);
  });

  it.each(["create", "replace", "onlyHere"])(
    "keeps Unset distinct from empty and omitted values on variable %s",
    (action) => {
      const { request, previewRef } = scopedReplacementSchema.parse(
        JSON.parse(actionBytes.replacement),
      );
      const base = { ...request, kind: "variable", action, previewRef };
      const unset = { ...base, value: null };
      const empty = { ...base, value: "" };
      expect(settingCommitRequestSchema.parse(unset)).toStrictEqual(unset);
      expect(settingCommitRequestSchema.parse(empty)).toStrictEqual(empty);
      if (action === "onlyHere") {
        expect(settingCommitRequestSchema.parse(base)).toStrictEqual(base);
      } else {
        expect(settingCommitRequestSchema.safeParse(base).success).toBe(false);
      }
      for (const kind of ["secret", "managed_profile", "env_override"]) {
        expect(
          settingCommitRequestSchema.safeParse({ ...unset, kind }).success,
        ).toBe(false);
      }
      if (action === "replace") {
        expect(
          settingCommitRequestSchema.safeParse({
            ...unset,
            inverseOf: "prior-operation",
          }).success,
        ).toBe(false);
      }
    },
  );

  it("binds a task-owned turn to its home and host without granting other operations", () => {
    const start = workStartSchema.parse(JSON.parse(scopedBytes.start));
    const {
      home,
      binding,
      operation: { target },
    } = start;
    const actor = { kind: "task", taskId: home.taskId, hostId: binding.hostId };
    const context = { actor, home, target, binding };
    const operation = { ...start.operation, actor };
    const turn = { ...start, operation };
    expect(workContextSchema.parse(context)).toEqual(context);
    expect(workStartSchema.parse(turn)).toEqual(turn);
    expect(targetedOperationSchema.safeParse(operation).success).toBe(false);
    expect(
      workContextSchema.safeParse({
        ...context,
        actor: { ...actor, personId: "starter" },
      }).success,
    ).toBe(false);
    expect(
      workContextSchema.safeParse({
        ...context,
        home: { ...home, taskId: "other" },
      }).success,
    ).toBe(false);
    expect(
      workStartSchema.safeParse({
        ...turn,
        binding: { ...binding, hostId: "other" },
      }).success,
    ).toBe(false);
    expect(
      workStartSchema.safeParse({
        ...turn,
        home: { ...home, homeEnvironmentId: "env_00000000000000000000000001" },
      }).success,
    ).toBe(false);
  });

  it.each(["onlyHere", "replace"])(
    "requires a verified sign-in reference for a profile %s",
    (action) => {
      const replacement = JSON.parse(actionBytes.replacement);
      const request = { ...replacement.request, action };
      const start = { ...replacement, request };
      expect(scopedReplacementSchema.parse(start)).toEqual(start);
      const commit = { ...request, previewRef: start.previewRef };
      const signInAuthorization = {
        attemptId: "00000000-0000-4000-8000-000000000001",
        authorizationId: "00000000-0000-4000-8000-000000000002",
      };
      const verified = { ...commit, signInAuthorization };
      expect(settingCommitRequestSchema.parse(verified)).toEqual(verified);
      expect(settingCommitRequestSchema.safeParse(commit).success).toBe(false);
      expect(
        settingCommitRequestSchema.safeParse({ ...commit, value: "raw" })
          .success,
      ).toBe(false);
      expect(
        settingCommitRequestSchema.safeParse({ ...verified, value: "raw" })
          .success,
      ).toBe(false);
      expect(
        settingCommitRequestSchema.safeParse({ ...verified, kind: "variable" })
          .success,
      ).toBe(false);
      const variable = { ...commit, kind: "variable", value: "text" };
      expect(settingCommitRequestSchema.parse(variable)).toEqual(variable);
    },
  );

  it("carries a calendar date only when counting began partway through the month", () => {
    const { spend } = JSON.parse(scopedBytes.billing);
    expect(monthlyTotalsSchema.parse(spend)).toEqual(spend);
    const upgrade = { ...spend, countedFromUtc: "2027-01-02" };
    expect(monthlyTotalsSchema.parse(upgrade)).toEqual(upgrade);
    for (const countedFromUtc of [null, "2027-01-02T00:00:00Z", "2027-01-32"]) {
      expect(
        monthlyTotalsSchema.safeParse({ ...spend, countedFromUtc }).success,
      ).toBe(false);
    }
  });
  it("accepts zero and null creation limits and requires a preview reference", () => {
    const create = JSON.parse(actionBytes.create);
    expect(environmentCreateSchema.parse(create)).toEqual(create);
    expect(create.initialLimit).toBe("0");
    expect(create.previewRef).not.toBe("");
    expect(
      environmentCreateSchema.parse({ ...create, initialLimit: null })
        .initialLimit,
    ).toBeNull();
    expect(
      environmentCreateSchema.safeParse({ ...create, initialLimit: undefined })
        .success,
    ).toBe(false);
    expect(
      environmentCreateSchema.safeParse({ ...create, initialLimit: "invalid" })
        .success,
    ).toBe(false);
    expect(
      environmentCreateSchema.safeParse({ ...create, previewRef: "" }).success,
    ).toBe(false);
  });

  it("describes shared names by kind without exposing their values", () => {
    const preview = JSON.parse(actionBytes.createPreview);
    expect(environmentCreatePreviewSchema.parse(preview)).toEqual(preview);
    expect(
      preview.everywhere.map(({ kind }: { kind: string }) => kind),
    ).toContain("connector");
    expect(preview.shared.map(({ kind }: { kind: string }) => kind)).toContain(
      "secret",
    );
    expect(
      environmentCreatePreviewSchema.safeParse({
        ...preview,
        shared: [{ kind: "secret", name: "Build", value: "hidden" }],
      }).success,
    ).toBe(false);
  });

  it("accepts a destination with one single-target provider", () => {
    const inventory = JSON.parse(actionBytes.inventory);
    const destination = inventory.destinations[0];
    expect(
      connectorInventorySchema.parse({
        ...inventory,
        destinations: [
          { ...destination, singleTargetProviders: ["github"] },
          ...inventory.destinations.slice(1),
        ],
      }).destinations[0]?.singleTargetProviders,
    ).toEqual(["github"]);
  });

  it("allows team only invitations and rejects duplicate destinations", () => {
    const invite = JSON.parse(actionBytes.invite);
    expect(environmentInvitationSchema.parse(invite)).toEqual(invite);
    expect(invite.choices[0].role).toBe("viewer");
    expect(
      environmentInvitationSchema.parse({ ...invite, choices: [] }).choices,
    ).toEqual([]);
    expect(
      environmentInvitationSchema.safeParse({
        ...invite,
        choices: [...invite.choices, invite.choices[0]],
      }).success,
    ).toBe(false);
  });

  it("lets a member leave through the leave action without selecting another seat", () => {
    const leave = JSON.parse(actionBytes.leave);
    expect(rosterChangeSchema.parse(leave)).toEqual(leave);
    expect(leave.kind).toBe("leave");
    expect(
      rosterChangeSchema.safeParse({ ...leave, seatId: "other-seat" }).success,
    ).toBe(false);
  });

  it("binds last editor confirmation to a preview reference", () => {
    const confirmation = JSON.parse(actionBytes.confirm);
    expect(rosterConfirmationSchema.parse(confirmation)).toEqual(confirmation);
    expect(confirmation.previewRef).not.toBe("");
    expect(confirmation.lastEditorConfirmed).toBe(true);
    expect(
      rosterConfirmationSchema.safeParse({ ...confirmation, previewRef: "" })
        .success,
    ).toBe(false);
  });

  it("lists visible connector destinations and local availability without hidden counts", () => {
    const inventory = JSON.parse(actionBytes.inventory);
    expect(connectorInventorySchema.parse(inventory)).toEqual(inventory);
    expect(inventory.destinations.length).toBeGreaterThan(0);
    expect(inventory.installations[0].usedIn).toHaveLength(1);
    expect(inventory.installations[0].excluded).toHaveLength(1);
    expect(inventory.installations[0].available).toBe(false);
    expect(
      connectorInventorySchema.safeParse({ ...inventory, hiddenCount: 1 })
        .success,
    ).toBe(false);
    const noInstallations = { ...inventory, installations: [] };
    expect(
      connectorInventorySchema.parse(noInstallations).installations,
    ).toEqual([]);
  });

  it("requires a nonempty fixed scope before connector setup", () => {
    const setup = JSON.parse(actionBytes.setup);
    expect(connectorSetupSchema.parse(setup)).toEqual(setup);
    expect(setup.scope.kind).toBe("fixed");
    expect(setup.scope.environmentIds.length).toBeGreaterThan(0);
    expect(
      connectorSetupSchema.safeParse({
        ...setup,
        scope: { ...setup.scope, environmentIds: [] },
      }).success,
    ).toBe(false);
  });

  it("excludes one connector target at a time", () => {
    const exclude = JSON.parse(actionBytes.exclude);
    expect(connectorScopeChangeSchema.parse(exclude)).toEqual(exclude);
    expect(exclude.kind).toBe("exclude");
    expect(
      connectorScopeChangeSchema.safeParse({
        ...exclude,
        target: [exclude.target, exclude.target],
      }).success,
    ).toBe(false);
  });
});
