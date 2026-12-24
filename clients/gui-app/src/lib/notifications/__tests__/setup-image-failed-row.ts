import { rowFromCloudFeedRow } from "@/stores/notifications/merged-notifications";

/** The cloud feed row of version 4's image failing to build for `env-1`. */
export function setupImageFailedRow(
  origin: {
    readonly epicId: string;
    readonly chatId: string;
    readonly hostId: string;
    readonly surface: "chat";
  } | null,
  epicTitle: string | null,
) {
  return rowFromCloudFeedRow({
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
  });
}
