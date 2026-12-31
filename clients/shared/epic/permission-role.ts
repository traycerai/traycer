/**
 * Lane adapters and renderers share this check so neither queues a write
 * when access is uncertain. A null wire role means the host cannot
 * attribute a grant and does not establish that access was revoked.
 */
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";

/**
 * Allow specific roles so additions default to unwritable. Decode first
 * with grantedRole, which maps a released peer's viewer to editor and
 * unknown values to null.
 */
export function isWritablePermissionRole(role: PermissionRole | null): boolean {
  return role === "owner" || role === "editor";
}
