import { Directory, File, Paths } from "expo-file-system";
import { isAvailableAsync, shareAsync } from "expo-sharing";

/** Kept apart so one sweep removes every file shared before. */
const outbox = new Directory(Paths.cache, "shared");

/** A name the share sheet shows and a file system takes, never a path. */
function fileNameOf(name: string): string {
  const safe = name
    .replace(/[/\\:\p{Cc}]+/gu, "-")
    .replace(/^\.+/, "")
    .trim();
  return safe === "" ? "file" : safe.slice(-200);
}

async function share(
  name: string,
  mediaType: string,
  write: (file: File) => Promise<void>,
): Promise<void> {
  if (!(await isAvailableAsync())) {
    throw new Error("Sharing is not available on this device.");
  }
  if (outbox.exists) outbox.delete();
  outbox.create({ intermediates: true });
  const file = new File(outbox, fileNameOf(name));
  file.create();
  await write(file);
  await shareAsync(file.uri, { mimeType: mediaType });
}

/** Opens the share sheet, which also saves to Files and to Photos. */
export function shareFile(file: {
  readonly name: string;
  readonly mediaType: string;
  readonly base64: string;
}): Promise<void> {
  return share(file.name, file.mediaType, (target) =>
    target.write(file.base64, { encoding: "base64" }),
  );
}

export function shareText(file: {
  readonly name: string;
  readonly text: string;
}): Promise<void> {
  return share(file.name, "text/plain", (target) => target.write(file.text));
}

// Expo's pickers and image resizer, and today's export code, each leave a copy.
const passedFolders = [
  "shared",
  "traycer-exports",
  "ImagePicker",
  "DocumentPicker",
  "ImageManipulator",
];
const passedFile = /^pasted-.*\.png$/;

/**
 * Deletes the copies of the person's files that sharing, exporting, picking and
 * pasting left in the cache folder. What the app still needs has its own copy.
 */
export function deletePassedFiles(): void {
  for (const name of passedFolders) {
    const folder = new Directory(Paths.cache, name);
    if (folder.exists) folder.delete();
  }
  for (const item of Paths.cache.list())
    if (item instanceof File && passedFile.test(item.name)) item.delete();
}
