import type { BigIntStats } from "node:fs";
import { lstat, readlink, unlink } from "node:fs/promises";
import { win32 } from "node:path";
import { runWindowsPowerShell } from "@traycer/protocol/config/data-root-target";
import { z } from "zod";
import { isErrnoException } from "../../runner/errors";
import { stopWith } from "./engine-types";

export const linkFactsSchema = z.strictObject({
  linkType: z.enum(["symlink", "file", "dir", "junction"]),
  // A POSIX link target can contain bytes that are not UTF-8.
  target: z.base64(),
});

type LinkFacts = z.infer<typeof linkFactsSchema>;

// Node reports junctions and both kinds of Windows symlink as S_IFLNK.
// The filesystem provider gets the link type and attributes from the entry,
// so directory symlinks can be identified even when their target is missing.
const WINDOWS_LINK_TYPE = `
$ErrorActionPreference = 'Stop'
$item = Get-Item -LiteralPath $env:TRAYCER_DATA_ROOT_PATH -Force
if ($item.LinkType -eq 'Junction') { 'junction' }
elseif ($item.LinkType -eq 'SymbolicLink') {
  if ($item.Attributes -band [IO.FileAttributes]::Directory) { 'dir' }
  else { 'file' }
}
`;

function sameLinkIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.isSymbolicLink() &&
    right.isSymbolicLink() &&
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.ctimeNs === right.ctimeNs &&
    left.mtimeNs === right.mtimeNs &&
    left.size === right.size
  );
}

/** Read the entry itself, returning null if it changes during the read. */
export async function readLinkFacts(
  path: string,
  relative: string,
  before: BigIntStats,
): Promise<LinkFacts | null> {
  let linkType: string = "symlink";
  let target: Buffer;
  let after: BigIntStats;
  try {
    target = await readlink(path, { encoding: "buffer" });
    if (process.platform === "win32") {
      linkType = (await runWindowsPowerShell(WINDOWS_LINK_TYPE, path)).trim();
    }
    after = await lstat(path, { bigint: true });
  } catch (error) {
    if (
      isErrnoException(error) &&
      (error.code === "ENOENT" ||
        error.code === "ENOTDIR" ||
        error.code === "EINVAL")
    )
      return null;
    throw stopWith(
      "blocked",
      "unsupported-entry",
      relative,
      "a link in the data folder could not be read",
    );
  }
  if (!sameLinkIdentity(before, after)) return null;
  const facts = linkFactsSchema.safeParse({
    linkType,
    target: target.toString("base64"),
  });
  if (!facts.success) {
    throw stopWith(
      "blocked",
      "unsupported-entry",
      relative,
      "a link in the data folder cannot be copied as the same kind of link",
    );
  }
  return facts.data;
}

export async function matchesCopiedLink(
  path: string,
  relative: string,
  stats: BigIntStats | null,
  link: LinkFacts,
  target: Buffer,
): Promise<boolean> {
  if (stats === null || !stats.isSymbolicLink()) return false;
  const actual = await readLinkFacts(path, relative, stats);
  return (
    actual?.linkType === link.linkType &&
    actual.target === target.toString("base64")
  );
}

export function assertRecreatableLink(link: LinkFacts, relative: string): void {
  if (process.platform !== "win32") return;
  const stored = Buffer.from(link.target, "base64");
  if (
    !windowsTargetRoundTrips(stored.toString("utf8"), stored, link.linkType)
  ) {
    throw stopWith(
      "blocked",
      "unsupported-entry",
      relative,
      "the data folder contains a link this move cannot recreate exactly",
    );
  }
}

function windowsTargetRoundTrips(
  raw: string,
  bytes: Buffer,
  type: LinkFacts["linkType"],
): boolean {
  if (
    !Buffer.from(raw).equals(bytes) ||
    raw.includes("/") ||
    (raw.endsWith("\\") && !/^[a-z]:\\$/iu.test(raw))
  )
    return false;
  // Node resolves junction targets and namespaced absolute symlink targets.
  // libuv reads ordinary drive and UNC targets back without the NT prefix.
  if (win32.isAbsolute(raw)) {
    return (
      /^(?:[a-z]:\\|\\\\[^?.\\])/iu.test(raw) && win32.resolve(raw) === raw
    );
  }
  // A drive-relative symlink is made absolute by CreateSymbolicLinkW.
  return type !== "junction" && !/^[a-z]:/iu.test(raw);
}

/** Rebase only absolute targets that name the source in the recorded spelling. */
export function destinationLinkTarget(
  entry: LinkFacts,
  sourceRoot: string,
  destinationRoot: string,
): Buffer {
  const original = Buffer.from(entry.target, "base64");
  const windows = process.platform === "win32";
  // On POSIX the target is an opaque byte string, even when it is absolute.
  const encoding = windows ? "utf8" : "latin1";
  const separator = windows ? "\\" : "/";
  const target = original.toString(encoding);
  if (windows ? !/^[a-z]:\\/iu.test(target) : !target.startsWith("/"))
    return original;

  const source = windows
    ? sourceRoot.replace(/\//gu, "\\")
    : Buffer.from(sourceRoot).toString("latin1");
  const prefix = source.split(separator);
  const parts = target.split(separator);
  if (
    !prefix.every((part, index) =>
      windows && index === 0
        ? part.toLowerCase() === parts[index]?.toLowerCase()
        : part === parts[index],
    )
  )
    return original;
  const suffix = parts.slice(prefix.length);
  if (
    suffix.some(
      (part, index) =>
        part === "." ||
        part === ".." ||
        (part === "" && index !== suffix.length - 1),
    )
  )
    return original;

  const result: Buffer[] = [Buffer.from(destinationRoot)];
  for (const part of suffix)
    result.push(Buffer.from(separator), Buffer.from(part, encoding));
  return Buffer.concat(result);
}

/** Delete only the link whose identity and kind the caller proved. */
export async function unlinkProvedLink(
  path: string,
  relative: string,
  proof: {
    readonly stats: BigIntStats;
    readonly linkType: LinkFacts["linkType"];
  },
): Promise<"removed" | "gone" | "changed"> {
  const current = await lstat(path, { bigint: true }).catch(
    (error: unknown) => {
      if (isErrnoException(error) && error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (current === null) return "gone";
  if (
    !sameLinkIdentity(proof.stats, current) ||
    (await readLinkFacts(path, relative, current))?.linkType !== proof.linkType
  )
    return "changed";
  await unlink(path);
  return "removed";
}
