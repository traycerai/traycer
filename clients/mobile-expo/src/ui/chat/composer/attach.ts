import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Alert, Linking } from "react-native";
import { MAX_FILE_ATTACHMENTS_PER_MESSAGE } from "@traycer/protocol/common/file-attachment";
import { FILE_ATTACHMENT_MAX_BYTES } from "@traycer/protocol/host/drafts/schemas";
import {
  FILE_ATTACHMENT_FALLBACK_MEDIA_TYPE,
  FILE_ATTACHMENT_NODE_TYPE,
  fileAttachmentAttrsOf,
  isPendingFileAttachmentAttrs,
  type ComposerFileAttachmentAttrs,
} from "@/lib/composer/file-attachments";
import type { ComputerClient } from "../../../client";
import { readImage } from "../../../native/clipboard";
import { toast } from "../../parts";
import type { Field } from "./field";
import { keepLocalFile, sweepLocalFiles } from "./local-files";
import { ImageTooLarge, prepareImage } from "./prepare-image";
import {
  cancelUpload,
  holdsFile,
  offerImage,
  resumeFile,
  takesFiles,
  uploadFile,
} from "./uploads";

type Remote = NonNullable<ComputerClient["remote"]>;

/** Something the person chose, still where the system put it. */
export interface Picked {
  readonly uri: string;
  readonly name: string;
  readonly mediaType: string;
}

function fail(message: string) {
  toast({ message, tone: "error" });
}

function fromAsset(asset: ImagePicker.ImagePickerAsset): Picked {
  const video = asset.type === "video";
  return {
    uri: asset.uri,
    name: asset.fileName ?? (video ? "Video.mov" : "Photo.jpg"),
    mediaType: asset.mimeType ?? (video ? "video/quicktime" : "image/jpeg"),
  };
}

export async function pickPhotos(): Promise<readonly Picked[]> {
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    orderedSelection: true,
    quality: 1,
  });
  return result.canceled ? [] : result.assets.map(fromAsset);
}

export async function takePhoto(): Promise<readonly Picked[]> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    Alert.alert(
      "Camera access is off",
      "Allow camera access for Traycer, then try again.",
      [
        { text: "Not now", style: "cancel" },
        { text: "Open Settings", onPress: () => void Linking.openSettings() },
      ],
    );
    return [];
  }
  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ["images"],
    quality: 1,
  });
  return result.canceled ? [] : result.assets.map(fromAsset);
}

export async function pickFiles(): Promise<readonly Picked[]> {
  const result = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({
    uri: asset.uri,
    name: asset.name,
    mediaType: asset.mimeType ?? FILE_ATTACHMENT_FALLBACK_MEDIA_TYPE,
  }));
}

export async function pastedImage(): Promise<readonly Picked[]> {
  const image = await readImage();
  if (image === null) return [];
  const file = new File(Paths.cache, "pasted-" + crypto.randomUUID() + ".png");
  await file.write(image.base64, { encoding: "base64" });
  return [
    { uri: file.uri, name: "Pasted image.png", mediaType: image.mediaType },
  ];
}

/** A picture a message can show. An SVG is text, so it goes as a file. */
function isPicture(item: Picked): boolean {
  return (
    item.mediaType.startsWith("image/") && item.mediaType !== "image/svg+xml"
  );
}

function sizeText(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  return (
    (megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)) + " MB"
  );
}

/** Deletes what a picker or a paste left in the cache. */
function discard(file: File) {
  if (file.uri.startsWith(Paths.cache.uri) && file.exists) file.delete();
}

async function attachPicture(
  field: Field,
  remote: Remote | null,
  item: Picked,
) {
  try {
    const { file, mimeType } = await prepareImage(new File(item.uri));
    const { size } = file;
    const hash = await keepLocalFile(file);
    discard(file);
    field.attach({
      type: "imageAttachment",
      attrs: {
        id: crypto.randomUUID(),
        fileName: item.name,
        mimeType,
        size,
        hash,
        byHashEligible: true,
      },
    });
    if (remote !== null) offerImage(remote, hash);
  } catch (error) {
    fail(
      error instanceof ImageTooLarge
        ? error.message
        : "Couldn’t attach the image. Please try adding it again.",
    );
  }
}

function attachedFiles(field: Field): number {
  return field
    .read()
    .attachments.filter((node) => node.type === FILE_ATTACHMENT_NODE_TYPE)
    .length;
}

async function attachFile(field: Field, remote: Remote | null, item: Picked) {
  const failed = () =>
    fail(`Couldn’t attach ${item.name}. Please try adding it again.`);
  try {
    const file = new File(item.uri);
    const { size } = file;
    if (size > FILE_ATTACHMENT_MAX_BYTES)
      return fail(
        `${item.name} is ${sizeText(size)}. Files can be up to ${sizeText(FILE_ATTACHMENT_MAX_BYTES)}.`,
      );
    const hash = await keepLocalFile(file);
    if (attachedFiles(field) >= MAX_FILE_ATTACHMENTS_PER_MESSAGE)
      return fail(
        `Couldn’t attach ${item.name}. A message can carry up to ${MAX_FILE_ATTACHMENTS_PER_MESSAGE} files.`,
      );
    const attrs: ComposerFileAttachmentAttrs = {
      id: crypto.randomUUID(),
      hash,
      fileName: item.name,
      mediaType: item.mediaType,
      size,
      uploadState: "pending",
    };
    field.attach({ type: FILE_ATTACHMENT_NODE_TYPE, attrs: { ...attrs } });
    if (remote !== null)
      uploadFile({ draftKey: field.key, attrs, remote }, failed);
  } catch {
    failed();
  }
}

/**
 * Puts what the person chose into the draft, one at a time and in order.
 * `wait` keeps it on the phone, for a computer that isn't up yet.
 */
export async function attach(
  field: Field,
  remote: Remote | null,
  items: readonly Picked[],
  wait: boolean,
) {
  sweepLocalFiles();
  for (const item of items) {
    await attachOne(field, remote, item, wait);
    // The draft has a copy of its own by now.
    discard(new File(item.uri));
  }
}

async function attachOne(
  field: Field,
  remote: Remote | null,
  item: Picked,
  wait: boolean,
) {
  if (isPicture(item)) await attachPicture(field, wait ? null : remote, item);
  else if (field.imagesOnly)
    fail("Files can’t be added while editing. Send them in a new message.");
  else if (wait) await attachFile(field, null, item);
  else if (remote === null)
    fail("Couldn’t attach the file. Connect to a computer, then try again.");
  else if (takesFiles(remote) === false)
    fail("Couldn’t attach the file. Update this computer to attach files.");
  else await attachFile(field, remote, item);
}

export function removeAttachment(field: Field, id: string) {
  cancelUpload(id);
  field.detach(id);
}

/**
 * Takes up uploads the last run left behind. `moved` says the draft came from
 * another computer, so this one needs its finished files too. Answers the ones
 * this device cannot send.
 */
export function resumeUploads(
  field: Field,
  remote: Remote,
  moved: boolean,
): ReadonlySet<string> {
  const lost = new Set<string>();
  for (const node of field.read().attachments) {
    if (node.type !== FILE_ATTACHMENT_NODE_TYPE) continue;
    const attrs = fileAttachmentAttrsOf(node.attrs);
    if (attrs === null) continue;
    if (!isPendingFileAttachmentAttrs(node.attrs)) {
      if (!moved || holdsFile(remote, attrs.id)) continue;
      field.unsettle(attrs.id);
    }
    if (!resumeFile({ draftKey: field.key, attrs, remote })) lost.add(attrs.id);
  }
  return lost;
}
