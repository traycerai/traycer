import { File as LocalFile } from "expo-file-system";
import {
  getDocumentAsync,
  type DocumentPickerAsset,
} from "expo-document-picker";
import {
  installOpenVsxTheme,
  type OpenVsxExtension,
} from "@/lib/themes/open-vsx";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import {
  importThemeFiles,
  importThemeText,
  type ThemeImportBatch,
} from "@/lib/themes/theme-import";
import { getThemeImportConflicts } from "@/lib/themes/theme-library";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

export type ImportSource =
  | { readonly kind: "extension"; readonly extension: OpenVsxExtension }
  | { readonly kind: "files"; readonly files: File[] }
  | { readonly kind: "json"; readonly text: string };

/** Themes read and waiting for a yes, with the saved ones they would replace. */
export interface StagedImport extends ThemeImportBatch {
  readonly baseline: string;
}

function conflicts(
  { themes, replaceCollectionIds }: ThemeImportBatch,
  saved: ThemeDefinition[],
): ThemeDefinition[] {
  return getThemeImportConflicts(saved, themes, replaceCollectionIds);
}

/** The saved themes this import would replace now. */
export function replacedBy(
  staged: StagedImport,
  saved: ThemeDefinition[],
): number {
  return conflicts(staged, saved).length;
}

async function read(
  source: ImportSource,
  signal: AbortSignal,
): Promise<ThemeImportBatch> {
  switch (source.kind) {
    case "extension": {
      const themes = await installOpenVsxTheme(source.extension, signal);
      return {
        themes,
        replaceCollectionIds: themes.flatMap((theme) =>
          theme.collection ? [theme.collection.id] : [],
        ),
      };
    }
    case "files":
      return importThemeFiles(source.files, signal);
    case "json":
      return {
        themes: importThemeText(source.text, "Imported theme"),
        replaceCollectionIds: [],
      };
  }
}

export async function stageImport(
  source: ImportSource,
  signal: AbortSignal,
): Promise<StagedImport> {
  const saved = useThemeLibraryStore.getState().themes;
  try {
    const batch = await read(source, signal);
    signal.throwIfAborted();
    if (
      new Set(batch.themes.map((theme) => theme.id)).size !==
      batch.themes.length
    )
      throw new Error(
        "These files contain duplicate theme identities. Import one version of each theme at a time.",
      );
    return { ...batch, baseline: JSON.stringify(conflicts(batch, saved)) };
  } catch (error) {
    if (error instanceof Error && error.name === "ZodError")
      throw new Error(
        "The theme contains unsupported values. Check its colors and syntax rules.",
      );
    throw error;
  }
}

/** New ids throughout, so nothing saved is replaced. A pack stays together. */
export function asCopies(
  themes: readonly ThemeDefinition[],
  newId: () => string,
): ThemeDefinition[] {
  const packs = new Map<string, string>();
  return themes.map((theme) => {
    if (theme.collection === undefined) return { ...theme, id: newId() };
    const id = packs.get(theme.collection.id) ?? `copy:${newId()}`;
    packs.set(theme.collection.id, id);
    return { ...theme, id: newId(), collection: { ...theme.collection, id } };
  });
}

/** Adds the themes to the library. Answers what went wrong, or null. */
export async function install(
  staged: StagedImport,
  copy: boolean,
): Promise<string | null> {
  const library = useThemeLibraryStore.getState();
  if (
    !copy &&
    JSON.stringify(conflicts(staged, library.themes)) !== staged.baseline
  )
    return "These themes changed while you were reviewing them. Review the import again or save copies to keep those changes.";
  const installed = await library.installThemes(
    copy ? asCopies(staged.themes, () => crypto.randomUUID()) : staged.themes,
    copy ? [] : staged.replaceCollectionIds,
    copy ? null : staged.baseline,
  );
  return installed
    ? null
    : (useThemeLibraryStore.getState().error ??
        "Theme changes could not be saved.");
}

function asFile(asset: DocumentPickerAsset): File {
  const local = new LocalFile(asset.uri);
  return {
    // The copy on disk is named by the system, so the name is the picked one.
    name: asset.name,
    lastModified: asset.lastModified,
    webkitRelativePath: "",
    size: local.size,
    type: local.type,
    arrayBuffer: () => local.arrayBuffer(),
    bytes: () => local.bytes(),
    slice: (start, end, type) => local.slice(start, end, type),
    stream: () => local.stream(),
    text: () => local.text(),
  };
}

/** Opens Files. Empty when nothing was picked. */
export async function pickThemeFiles(): Promise<File[]> {
  const picked = await getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });
  return picked.canceled ? [] : picked.assets.map(asFile);
}
