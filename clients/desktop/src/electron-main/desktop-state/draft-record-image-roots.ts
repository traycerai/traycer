import { hexHashesIn } from "../draft-images/draft-image-store";
import { DRAFT_ROUTE_KEYS } from "./desktop-state-routes";
import type { DesktopStateService } from "./desktop-state-service";

/**
 * Every image hash the unsent-draft records name, as main serves them, and
 * every hash a pending legacy stage names before its apply puts it in a
 * draft: the persisted roots draft-image collection keeps. A draft entry is
 * a JSON string, and the scan finds a hash inside one without parsing it.
 * Throws while any of the records, or a stage that may exist, is unknown, so
 * collection holds rather than taking unknown for empty.
 */
export function draftRecordImageRoots(
  service: DesktopStateService,
): Set<string> {
  const roots = new Set<string>();
  hexHashesIn(service.deviceRecordValues(DRAFT_ROUTE_KEYS), roots);
  hexHashesIn(service.pendingLegacyBatches(), roots);
  return roots;
}
