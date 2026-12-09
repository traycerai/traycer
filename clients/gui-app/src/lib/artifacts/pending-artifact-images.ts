import {
  heldBodyJournal,
  type KeptPendingImage,
} from "@/lib/persist/held-body-journal";
import {
  finishOwedArtifactImage,
  observeOwedArtifactImages,
  type OwedArtifactImage,
} from "./owed-artifact-images";

/**
 * Keeps each owed image on the device while its bytes are owed, so ending
 * the app does not leave its picture in the body with no bytes on any
 * server. A record is written when the owner takes an image on and deleted
 * when it settles; the next open of the task finishes what is left.
 */
const kept = new Map<string, KeptPendingImage>();

function keptKey(image: OwedArtifactImage): string {
  return JSON.stringify([
    image.epicId,
    image.artifactId,
    image.userId,
    image.attachmentHash,
  ]);
}

observeOwedArtifactImages({
  owed: (image) => {
    if (image.userId === null) return;
    kept.set(
      keptKey(image),
      heldBodyJournal.keepImage(image.userId, image.epicId, image.artifactId, {
        bytes: image.bytes,
        src: image.src,
        attachmentHash: image.attachmentHash,
      }),
    );
  },
  settled: (image) => {
    const key = keptKey(image);
    kept.get(key)?.forget();
    kept.delete(key);
  },
});

/**
 * Finishes the images this account's task left owed on the device: each joins
 * the owner, which commits it on a session of that account. A record whose
 * image settles is deleted; one the owner is still finishing stays until it
 * does.
 */
export async function restorePendingArtifactImages(
  accountSubject: string,
  epicId: string,
): Promise<void> {
  const taken = await heldBodyJournal.takeImages(accountSubject, epicId);
  for (const pending of taken) {
    void finishOwedArtifactImage({
      epicId,
      artifactId: pending.artifactId,
      userId: accountSubject,
      ...pending.image,
    }).then(
      () => {
        pending.forget();
      },
      () => {
        pending.abandon();
      },
    );
  }
}
