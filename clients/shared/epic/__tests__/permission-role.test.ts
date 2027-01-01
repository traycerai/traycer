/**
 * Record<PermissionRole, boolean> forces a decision for each new role.
 * Test wire values through grantedRole so an unknown role cannot silently
 * queue writes against an epic the caller may have lost.
 */
import { describe, expect, it } from "vitest";
import { grantedRole } from "@traycer/protocol/common/permission-role";
import { LatestPermissionRoleSchema } from "@traycer/protocol/host/epic/unary-schemas";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import { isWritablePermissionRole } from "../permission-role";

const WRITABLE_BY_ROLE: Record<PermissionRole, boolean> = {
  owner: true,
  editor: true,
};

/** The view-only role, as a released peer still spells it. */
const VIEWER_WIRE_ROLE = "viewer";

describe("isWritablePermissionRole", () => {
  it("answers true for every role a grant may hold", () => {
    expect(isWritablePermissionRole("owner")).toBe(WRITABLE_BY_ROLE.owner);
    expect(isWritablePermissionRole("editor")).toBe(WRITABLE_BY_ROLE.editor);
  });

  it("fails closed on null", () => {
    // A host unable to attribute a role cannot authorize writes.
    expect(isWritablePermissionRole(null)).toBe(false);
  });

  it("answers true for the view-only wire role: it reads as editor", () => {
    expect(isWritablePermissionRole(grantedRole(VIEWER_WIRE_ROLE))).toBe(true);
  });

  it("fails closed on a wire role that grants nothing", () => {
    expect(isWritablePermissionRole(grantedRole("auditor"))).toBe(false);
    expect(isWritablePermissionRole(grantedRole("Viewer"))).toBe(false);
  });

  it("covers every role the released enum actually carries", () => {
    // Catch stale table keys and keep accepting released peers' viewer role.
    for (const role of [...Object.keys(WRITABLE_BY_ROLE), VIEWER_WIRE_ROLE]) {
      expect(() => LatestPermissionRoleSchema.parse(role)).not.toThrow();
    }
  });
});
