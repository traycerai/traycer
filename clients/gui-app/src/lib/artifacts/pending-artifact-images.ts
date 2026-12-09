import {
  heldBodyJournal,
  type KeptPendingImage,
} from "@/lib/persist/held-body-journal";
import {
  finishOwedArtifactImage,
  observeOwedArtifactImages,
  standDownOwedArtifactImage,
  type OwedArtifactImage,
} from "./owed-artifact-images";

/**
 * Keeps each image whose node is in a body on the device while its bytes are
 * owed, so ending the app does not leave its picture in the body with no bytes
 * on any server. A record is written when the node goes in, or when the owner
 * takes an image on, under one key per picture; it is deleted when the bytes
 * are committed or the picture refused, and the next open of the task
 * finishes what is left.
 */
const kept = new Map<string, KeptPendingImage>();

function keptKey(image: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly userId: string | null;
  readonly attachmentHash: string;
}): string {
  return JSON.stringify([
    image.epicId,
    image.artifactId,
    image.userId,
    image.attachmentHash,
  ]);
}

function keep(
  image: OwedArtifactImage & { readonly userId: string },
): KeptPendingImage {
  const record = heldBodyJournal.keepImage(
    image.userId,
    image.epicId,
    image.artifactId,
    {
      src: image.src,
      attachmentHash: image.attachmentHash,
      ...("bytes" in image
        ? { bytes: image.bytes }
        : { remoteUrl: image.remoteUrl }),
    },
  );
  kept.set(keptKey(image), record);
  return record;
}

/**
 * Keeps an image whose first commit runs where it was inserted, from the
 * moment its node is in the body. The answer forgets it once that commit
 * lands or a refusal has rolled it back. An image handed to the owner instead
 * is not forgotten here: the owner keeps the same record, and its settlement
 * forgets it.
 */
export function keepCommittingImage(image: OwedArtifactImage): () => void {
  const { userId } = image;
  if (userId === null) return () => {};
  const key = keptKey(image);
  const record = keep({ ...image, userId });
  return () => {
    if (kept.get(key) !== record) return;
    kept.delete(key);
    record.forget();
  };
}

observeOwedArtifactImages({
  owed: (image) => {
    const { userId } = image;
    if (userId === null) return;
    keep({ ...image, userId });
  },
  settled: (image) => {
    const key = keptKey(image);
    kept.get(key)?.forget();
    kept.delete(key);
  },
});

// A hand-off of the task gave the record to whichever instance takes it next:
// this one's owner sends nothing more for it.
heldBodyJournal.observeImagesHandedOff((image) => {
  const owed = { ...image, userId: image.accountSubject };
  kept.delete(keptKey(owed));
  standDownOwedArtifactImage(owed);
});

/**
 * Finishes the images this account's task left owed on the device: each joins
 * the owner, which commits it on a session of that account. A record whose
 * image settles is deleted; one the owner is still finishing stays until it
 * does, and one handed off meanwhile belongs to whichever instance takes it.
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
    }).then((result) => {
      if (result !== "handed-off") pending.forget();
    });
  }
}
