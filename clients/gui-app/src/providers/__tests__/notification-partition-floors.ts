import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

/**
 * Every UNARY floor mixed mode admits on, staged together - the ONE fixture
 * for it, shared by the provider suite and the cloud-view consumption suite.
 *
 * The WHOLE set, not the subset any one path happens to use:
 * `useNotificationFeedModeFor` admits on all of them, so omitting one drops a
 * suite into local mode and the failure surfaces as unrelated cloud assertions
 * rather than as a version problem.
 *
 * Missing entries read as null and fail closed. Update this shared fixture
 * in the same change as each new floor.
 */
export function stageNotificationPartitionFloors(
  hostIds: ReadonlyArray<string>,
): void {
  for (const hostId of hostIds) {
    recordNegotiatedHostManifest(hostId, {
      "host.notifications.list": { major: 2, minor: 2 },
      "host.notifications.markAllRead": { major: 1, minor: 1 },
      "host.notifications.indicatorState": { major: 1, minor: 1 },
      "host.notifications.clearAll": { major: 1, minor: 1 },
    });
  }
}
