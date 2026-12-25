import type { WorkspaceBrowseFolderEntryV11 } from "@traycer/protocol/host/workspace/unary-schemas";
import {
  isAbsolutePath,
  lastSeparatorIndex,
  rootLengthOf,
  separatorOf,
} from "@traycer/protocol/host/agent/gui/path-display";
import { fuzzyMatchNames, type FuzzyMatch } from "@/lib/fuzzy-folder-match";

/**
 * The path field's rules, as `gui-app/src/components/remote-folder-picker-dialog.tsx`
 * keeps them private: everything up to the last separator is the directory
 * being listed, and what follows filters it.
 */
export interface BrowseInput {
  /** False when the field holds something that is not a path yet. */
  readonly valid: boolean;
  /** Null is the computer's home folder. */
  readonly directoryPath: string | null;
  readonly filter: string;
}

export interface Listing {
  readonly directoryPath: string;
  readonly parentPath: string | null;
  readonly entries: readonly WorkspaceBrowseFolderEntryV11[];
}

export interface AddState {
  /** What Add submits, or null while there is nothing to add. */
  readonly target: string | null;
  /** The last segment names a folder that does not exist yet. */
  readonly creates: boolean;
}

const HOME: BrowseInput = { valid: true, directoryPath: null, filter: "" };

/** A POSIX folder named `foo\` still needs its `/`, so only the path's own separator counts. */
export function withTrailingSeparator(path: string): string {
  const separator = separatorOf(path);
  return path.endsWith(separator) ? path : path + separator;
}

function isTildeOnly(raw: string): boolean {
  return raw === "~" || raw === "~/" || raw === "~\\";
}

function startsWithTilde(path: string): boolean {
  return path.startsWith("~/") || path.startsWith("~\\");
}

/** `input` null is the field before anyone touched it. */
export function parseBrowseInput(
  input: string | null,
  home: string | null,
): BrowseInput {
  if (input === null) return HOME;
  // A folder may end in a space, so only the leading side is trimmed.
  const raw = input.trimStart();
  const collapsed = raw.trimEnd();
  if (collapsed === "" || isTildeOnly(collapsed)) return HOME;
  let path = raw;
  if (startsWithTilde(path)) {
    // Listing home is what teaches the picker where `~` points.
    if (home === null) return HOME;
    path = home + path.slice(1);
  }
  if (!isAbsolutePath(path))
    return { valid: false, directoryPath: null, filter: "" };
  const last = lastSeparatorIndex(path);
  const root = rootLengthOf(path);
  // A UNC share root does not end in a separator, so the root is measured
  // rather than read off the last one.
  if (last < root)
    return {
      valid: true,
      directoryPath: path.slice(0, root),
      filter: path.slice(root),
    };
  return {
    valid: true,
    directoryPath: path.slice(0, last),
    filter: path.slice(last + 1),
  };
}

/** The field's text: what was typed, else where the listing is. */
export function shownInput(
  input: string | null,
  listing: Listing | null,
  home: string | null,
): string {
  if (input !== null) return input;
  if (listing !== null) return withTrailingSeparator(listing.directoryPath);
  return home === null ? "" : withTrailingSeparator(home);
}

function parentOf(path: string): string {
  const root = rootLengthOf(path);
  const last = lastSeparatorIndex(path);
  return last < root ? path.slice(0, root) : path.slice(0, last);
}

/** Where "up" leads. A folder that cannot be listed still has a parent. */
export function upPath(
  listing: Listing | null,
  parsed: BrowseInput,
): string | null {
  if (listing !== null) return listing.parentPath;
  if (!parsed.valid || parsed.directoryPath === null) return null;
  const parent = parentOf(parsed.directoryPath);
  return parent === parsed.directoryPath ? null : parent;
}

/** Hidden folders show with the setting on, or while the filter starts with a dot. */
export function matchFolders(
  listing: Listing | null,
  filter: string,
  showHidden: boolean,
): readonly FuzzyMatch<WorkspaceBrowseFolderEntryV11>[] {
  if (listing === null) return [];
  const visible =
    showHidden || filter.startsWith(".")
      ? listing.entries
      : listing.entries.filter(
          (entry) => !entry.hidden && !entry.name.startsWith("."),
        );
  return fuzzyMatchNames(visible, (entry) => entry.name, filter);
}

function addTarget(
  input: string | null,
  home: string | null,
  listing: Listing | null,
): string | null {
  if (input === null) return listing?.directoryPath ?? home;
  const raw = input.trimStart();
  const collapsed = raw.trimEnd();
  if (collapsed === "") return null;
  if (isTildeOnly(collapsed)) return home ?? listing?.directoryPath ?? null;
  let path = raw;
  if (startsWithTilde(path)) {
    if (home === null) return null;
    path = home + path.slice(1);
  }
  if (!isAbsolutePath(path)) return null;
  const root = rootLengthOf(path);
  const separator = separatorOf(path);
  while (path.length > root && path.endsWith(separator))
    path = path.slice(0, -1);
  return path;
}

/**
 * What Add does with the field as it stands. A folder that was never listed
 * can still be added; one that a listing proves missing is created, on a
 * computer that can.
 */
export function readAddState(options: {
  readonly input: string | null;
  readonly parsed: BrowseInput;
  readonly listing: Listing | null;
  readonly home: string | null;
  readonly canCreate: boolean;
}): AddState {
  const { input, parsed, listing, home, canCreate } = options;
  const { filter } = parsed;
  const creates =
    input !== null &&
    parsed.valid &&
    filter !== "" &&
    filter !== "." &&
    filter !== ".." &&
    listing !== null &&
    !listing.entries.some((entry) => entry.name === filter);
  if (creates && !canCreate) return { target: null, creates: false };
  return { target: addTarget(input, home, listing), creates };
}
