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
} from "../settings-codecs";
import { actionBytes } from "./environment-actions-fixtures";

describe("environment action contracts", () => {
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
