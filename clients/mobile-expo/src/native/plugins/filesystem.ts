/** The part of `@capacitor/filesystem` that saving a file uses, on Expo. */
import { Directory as Folder, File, Paths } from "expo-file-system";

export enum Directory {
  Documents = "DOCUMENTS",
  Cache = "CACHE",
}

interface Target {
  readonly path: string;
  readonly directory: Directory;
}

function fileAt({ path, directory }: Target): File {
  return new File(
    directory === Directory.Cache ? Paths.cache : Paths.document,
    ...path.split("/"),
  );
}

function makeFolder(file: File): void {
  const folder: Folder = file.parentDirectory;
  folder.create({ intermediates: true, idempotent: true });
}

export const Filesystem = {
  async stat(target: Target): Promise<{ readonly uri: string }> {
    const file = fileAt(target);
    if (!file.exists) throw new Error("The file does not exist.");
    return { uri: file.uri };
  },

  async writeFile(
    options: Target & { readonly data: string },
  ): Promise<{ readonly uri: string }> {
    const file = fileAt(options);
    makeFolder(file);
    file.create({ overwrite: true });
    await file.write(options.data, { encoding: "base64" });
    return { uri: file.uri };
  },

  async downloadFile(
    options: Target & { readonly url: string },
  ): Promise<{ readonly path: string }> {
    const file = fileAt(options);
    makeFolder(file);
    const saved = await File.downloadFileAsync(options.url, file);
    return { path: saved.uri };
  },
};
