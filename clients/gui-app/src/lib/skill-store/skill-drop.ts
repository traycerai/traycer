import { unzipSync } from "fflate";
import { parseDocument } from "yaml";
import { utf8Text } from "@traycer-clients/shared/cloud-chat/bytes";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";
import { SKILL_NAME_PATTERN } from "@/components/settings/panels/provider-skill-composer-model";
import { SKILL_ENTRY_FILE } from "@/components/settings/panels/provider-skill-markdown";

/** One file of a skill folder, by its path from the folder's root. */
export interface SkillFolderFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** What Add skill was given: a dropped folder, already walked, or one file. */
export type DroppedEntry =
  | {
      readonly kind: "folder";
      readonly name: string;
      readonly files: readonly SkillFolderFile[];
    }
  | {
      readonly kind: "file";
      readonly name: string;
      readonly bytes: Uint8Array;
    };

/** A skill read from what Add skill was given, which `label` names. */
export interface DroppedSkill {
  readonly kind: "skill";
  readonly label: string;
  readonly files: readonly SkillFolderFile[];
  readonly name: string;
  readonly description: string;
}

/** What Add skill read from what it was given. */
export type SkillDrop =
  | DroppedSkill
  | { readonly kind: "not-a-skill" | "too-large"; readonly label: string }
  /** It is one but for its name, which no skill can have. */
  | { readonly kind: "name-refused"; readonly name: string };

/**
 * The most a skill's files hold together. The server takes a write of 16 MiB
 * (`SKILL_WRITE_BODY_LIMIT_BYTES`), in which they are base64, four bytes for
 * three, and their paths and the rest of the write need room too.
 */
export const SKILL_MAX_MEGABYTES = 12;

/** An editor's temporary file, by chokidar's atomic-save filter. */
const EDITOR_TEMPORARY = /\..*\.(sw[px])$|~$|\.subl.*\.tmp/;

/**
 * A name never part of a skill: a dot file or folder, the `__MACOSX` folder a
 * Mac adds to a zip, a `node_modules` folder, or an editor's temporary file.
 * The store refuses a skill holding any of these; the last two are the
 * server's own rule, copied from its `tree-names.ts`
 * (`isPrunedTreeDirectoryName`, `isEditorTemporaryName`).
 */
export function isLeftOut(segment: string): boolean {
  return (
    segment.startsWith(".") ||
    segment === "__MACOSX" ||
    segment === "node_modules" ||
    EDITOR_TEMPORARY.test(segment)
  );
}

/** "Not a skill", naming each thing that was given. */
export function notASkill(names: readonly string[]): SkillDrop {
  return { kind: "not-a-skill", label: names.join(", ") };
}

/**
 * Reads what was given as a skill: one folder, one `.zip` or one `SKILL.md`.
 * A skill has exactly one `SKILL.md`, at the root of the folder, of the zip,
 * or of the zip's one top folder, whose front matter gives a name and a
 * description. Anything else, a zip of several skills or a path the store
 * cannot hold included, is not a skill. A name that no skill can have, and one
 * larger than the store takes, are said to be so.
 */
export function readSkillDrop(dropped: readonly DroppedEntry[]): SkillDrop {
  const names = dropped.map((entry) => entry.name);
  const files = dropped.length === 1 ? folderFiles(dropped[0]) : null;
  const document =
    files === null || !storable(files) ? null : skillDocument(files);
  if (document === null) return notASkill(names);
  const { name } = document;
  if (!SKILL_NAME_PATTERN.test(name)) return { kind: "name-refused", name };
  const label = names.join(", ");
  const held = document.files.reduce((sum, { bytes }) => sum + bytes.length, 0);
  return held > SKILL_MAX_MEGABYTES * 1_000_000
    ? { kind: "too-large", label }
    : { kind: "skill", label, ...document };
}

function folderFiles(entry: DroppedEntry): readonly SkillFolderFile[] | null {
  if (entry.kind === "folder")
    return entry.files.filter((file) => isKept(file.path));
  if (entry.name === SKILL_ENTRY_FILE)
    return [{ path: SKILL_ENTRY_FILE, bytes: entry.bytes }];
  if (!entry.name.toLowerCase().endsWith(".zip")) return null;
  const unzipped = unzipOrNull(entry.bytes);
  return unzipped === null
    ? null
    : insideOneTopFolder(
        Object.entries(unzipped).map(([name, bytes]) => ({
          path: zipPath(name),
          bytes,
        })),
      );
}

/** A zip entry's path as a skill names it: `/`-separated, with no leading `./`, as a zip made on Windows may have. */
function zipPath(name: string): string {
  return name.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
}

function isKept(path: string): boolean {
  return !path.split("/").some(isLeftOut);
}

/** The zip's files, leaving out its folders and what is never part of a skill; null for bytes that are not a zip. */
function unzipOrNull(bytes: Uint8Array): Record<string, Uint8Array> | null {
  try {
    return unzipSync(bytes, {
      filter: (file) => {
        const path = zipPath(file.name);
        return path.length > 0 && !path.endsWith("/") && isKept(path);
      },
    });
  } catch {
    return null;
  }
}

/** A zip made from a skill folder holds that folder, so its files are read from inside it. */
function insideOneTopFolder(
  files: readonly SkillFolderFile[],
): readonly SkillFolderFile[] {
  const top = files.at(0)?.path.split("/")[0];
  if (top === undefined || files.some((file) => file.path === SKILL_ENTRY_FILE))
    return files;
  const prefix = `${top}/`;
  return files.every((file) => file.path.startsWith(prefix))
    ? files.map((file) => ({ ...file, path: file.path.slice(prefix.length) }))
    : files;
}

/**
 * Paths the store can hold, or it refuses the whole skill: each one a path an
 * artifacts tree takes, none listed twice in any case, and none also the
 * folder of another.
 */
function storable(files: readonly SkillFolderFile[]): boolean {
  const paths = new Set(files.map((file) => file.path.toLowerCase()));
  return (
    paths.size === files.length &&
    files.every(
      (file) =>
        artifactManifestPathSchema.safeParse(file.path).success &&
        foldersOf(file.path.toLowerCase()).every(
          (folder) => !paths.has(folder),
        ),
    )
  );
}

/** Each folder a path sits in: `a/b/c.md` sits in `a` and `a/b`. */
function foldersOf(path: string): string[] {
  const segments = path.split("/");
  return segments
    .slice(1)
    .map((_, depth) => segments.slice(0, depth + 1).join("/"));
}

/**
 * The skill's name and description, and the files to add. The server and
 * agents' harnesses read front matter as strict YAML, which a plain value
 * holding ": " breaks, as a description often does. When YAML cannot read it,
 * the `name:` and `description:` lines are quoted, and the skill is added with
 * that `SKILL.md`, so what is stored reads alike everywhere; every other byte
 * stays as given.
 */
function skillDocument(files: readonly SkillFolderFile[]): {
  readonly name: string;
  readonly description: string;
  readonly files: readonly SkillFolderFile[];
} | null {
  const entries = files.filter(
    (file) => file.path.split("/").at(-1) === SKILL_ENTRY_FILE,
  );
  if (entries.length !== 1 || entries[0].path !== SKILL_ENTRY_FILE) return null;
  const text = textOrNull(entries[0].bytes);
  if (text === null) return null;
  const read = frontMatter(text);
  if (read !== null) return { ...read, files };
  const quoted = withPlainLinesQuoted(text);
  const requoted = quoted === null ? null : frontMatter(quoted);
  if (quoted === null || requoted === null) return null;
  const original = entries[0].bytes;
  // Decoding dropped a leading byte-order mark; it goes back on, so only the quoted lines differ.
  const byteOrderMark =
    original[0] === 0xef && original[1] === 0xbb && original[2] === 0xbf
      ? "\uFEFF"
      : "";
  const bytes = new TextEncoder().encode(`${byteOrderMark}${quoted}`);
  return {
    ...requoted,
    files: files.map((file) =>
      file.path === SKILL_ENTRY_FILE ? { path: file.path, bytes } : file,
    ),
  };
}

/**
 * `text` with its front matter's top-level `name:` and `description:` lines
 * quoted where their value is plain: on the same line, and not already quoted,
 * a block, a list, a map or followed by a comment. Null when YAML can read the
 * front matter as it is, so one it reads but refuses, such as
 * `description: ~`, stays refused; and null when no line changes.
 */
function withPlainLinesQuoted(text: string): string | null {
  const opening = /^---(?!-)[^\r\n]*\r?\n/.exec(text);
  if (opening === null) return null;
  const tail = text.slice(opening[0].length);
  const closing = /^---[ \t]*\r?$/m.exec(tail);
  if (closing === null) return null;
  const block = tail.slice(0, closing.index);
  if (readsAsYaml(block)) return null;
  const quotedBlock = block.replace(
    /^(name|description):((?:[ \t][^\r\n]*?)?)(\r?)$/gm,
    (line: string, key: string, rest: string, carriage: string) => {
      const value = rest.trim();
      return value === "" || /^["'|>[{&*!]/.test(value) || /[ \t]#/.test(value)
        ? line
        : `${key}: ${JSON.stringify(value)}${carriage}`;
    },
  );
  return quotedBlock === block
    ? null
    : `${opening[0]}${quotedBlock}${tail.slice(closing.index)}`;
}

function textOrNull(bytes: Uint8Array): string | null {
  try {
    return utf8Text(bytes);
  } catch {
    return null;
  }
}

/**
 * The name and description in `SKILL.md`'s front matter, read as the server
 * reads them: YAML between `---` lines at the top. Null when either is
 * missing or the name is not one a skill can have.
 */
function frontMatter(
  raw: string,
): { readonly name: string; readonly description: string } | null {
  const text = raw.startsWith("﻿") ? raw.slice(1) : raw;
  const opening = /^---(?!-)([^\r\n]*)\r?\n/.exec(text);
  if (opening === null) return null;
  const language = opening[1].trim().toLowerCase();
  if (language !== "" && language !== "yaml" && language !== "yml") return null;
  const tail = text.slice(opening[0].length);
  const closing = /^---[ \t]*\r?$/m.exec(tail);
  const data = closing === null ? null : yamlData(tail.slice(0, closing.index));
  if (data === null) return null;
  const name = stringField(data, "name");
  const description = stringField(data, "description");
  return name === null || description === null ? null : { name, description };
}

/** Whether YAML reads `source` with no error or warning, whatever it holds. */
function readsAsYaml(source: string): boolean {
  const document = parseDocument(source, { merge: true });
  return document.errors.length === 0 && document.warnings.length === 0;
}

function yamlData(source: string): object | null {
  try {
    const document = parseDocument(source, { merge: true });
    if (document.errors.length > 0 || document.warnings.length > 0) return null;
    const data: unknown = document.toJS({ maxAliasCount: 100 });
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? data
      : null;
  } catch {
    return null;
  }
}

function stringField(data: object, key: string): string | null {
  const value: unknown = Reflect.get(data, key);
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}
