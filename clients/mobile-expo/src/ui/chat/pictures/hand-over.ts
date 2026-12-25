import { setImageAsync } from "expo-clipboard";
import { File } from "expo-file-system";
import { storeFile } from "../../resources/files/assets";
import { shareFile } from "../../resources/files/share";

export function isRemote(uri: string): boolean {
  return /^https?:/i.test(uri);
}

const DATA = /^data:image\/([a-z0-9.+-]+)(;base64)?,/i;
const EXTENSIONS: Partial<Record<string, string>> = {
  jpeg: "jpg",
  "svg+xml": "svg",
};

/** The picture as a file of this phone. */
async function fileOf(uri: string): Promise<File> {
  if (isRemote(uri)) {
    const folder = new File(await storeFile("picture", "")).parentDirectory;
    return File.downloadFileAsync(uri, folder, { idempotent: true });
  }
  const data = DATA.exec(uri);
  if (data === null) return new File(uri);
  const [head, subtype, base64] = data;
  const type = subtype.toLowerCase();
  const name = `Picture.${EXTENSIONS[type] ?? type}`;
  const body = uri.slice(head.length);
  if (base64 === undefined)
    return new File(await storeFile(name, decodeURIComponent(body)));
  const file = new File(await storeFile(name, ""));
  await file.write(body, { encoding: "base64" });
  return file;
}

/** The share sheet, which also saves to Photos and to Files. */
export async function sharePicture(uri: string): Promise<void> {
  await shareFile((await fileOf(uri)).uri);
}

export async function copyPicture(uri: string): Promise<void> {
  await setImageAsync(await (await fileOf(uri)).base64());
}
