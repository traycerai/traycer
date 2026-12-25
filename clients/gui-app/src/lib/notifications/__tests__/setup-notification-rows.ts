import type { HostNotificationsCloudFeedRowV115 } from "@traycer/protocol/host/notifications/contracts";
import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";

interface SetupOriginChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly surface: "chat";
}

/** What the cloud feed sends for version 4's image failing to build for `env-1`. */
export function setupImageFailedFeedRow(
  origin: SetupOriginChat | null,
  epicTitle: string | null,
): HostNotificationsCloudFeedRowV115 {
  return {
    entryId: "setup-failed-1",
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: "setup-image-failed:build-1",
    entry: {
      id: "setup-failed-1",
      updatedAt: 1,
      readAt: null,
      kind: "setup.image.failed",
      sourceRef: null,
      severity: "failure",
      outcome: "errored",
      epicId: origin?.epicId ?? null,
      chatId: origin?.chatId ?? null,
      payload: {
        kind: "setup_image_failed",
        environmentId: "env-1",
        os: "windows",
        versionNumber: 4,
        origin,
      },
    },
    presentation: { epicTitle, chatTitle: null },
  };
}

/** {@link setupImageFailedFeedRow} as the list draws it. */
export function setupImageFailedRow(
  origin: SetupOriginChat | null,
  epicTitle: string | null,
) {
  return rowFromCloudFeedRow(setupImageFailedFeedRow(origin, epicTitle));
}

/** The cloud feed row of Ada sending `env-1`'s version `version-1` to be saved. */
export function setupProposalSentRow(readAt: number | null) {
  return rowFromCloudFeedRow({
    entryId: "setup-sent-1",
    originHostId: "00000000-0000-0000-0000-000000000000",
    coalesceKey: "setup-proposal-sent:version-1",
    entry: {
      id: "setup-sent-1",
      updatedAt: 1,
      readAt,
      kind: "setup.proposal.sent",
      sourceRef: null,
      severity: "needs_action",
      outcome: "completed",
      epicId: null,
      chatId: null,
      payload: {
        kind: "setup_proposal_sent",
        environmentId: "env-1",
        versionId: "version-1",
        actorName: "Ada",
        repositories: ["web"],
      },
    },
    presentation: { epicTitle: null, chatTitle: null },
  });
}
