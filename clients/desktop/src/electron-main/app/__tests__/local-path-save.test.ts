import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLocalPathSaveTargets,
  type LocalPathSaveTargets,
} from "../local-path-save";

const SENDER = 7;

let root: string;
let dataRoot: string;
let scratch: string;
let downloads: string;
let targets: LocalPathSaveTargets;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "traycer-local-path-save-"));
  dataRoot = path.join(root, "data");
  scratch = path.join(dataRoot, "epics", "epic-1", "scratch");
  downloads = path.join(root, "Downloads");
  await mkdir(scratch, { recursive: true });
  await mkdir(downloads, { recursive: true });
  let nextId = 0;
  targets = createLocalPathSaveTargets({
    dataRoot: () => dataRoot,
    newId: () => {
      nextId += 1;
      return `id-${nextId}`;
    },
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A pick for a file the user named `fileName` in Downloads. */
function pickFile(fileName: string) {
  return targets.remember(SENDER, {
    kind: "file",
    filePath: path.join(downloads, fileName),
  });
}

/** What the host's copy job leaves in scratch for a file pick. */
async function stageFile(
  stagingName: string,
  content: string,
): Promise<string> {
  const staged = path.join(scratch, stagingName);
  await writeFile(staged, content);
  return staged;
}

describe("createLocalPathSaveTargets", () => {
  it("moves the pick's staged file to the file the user named", async () => {
    const target = pickFile("report.pdf");
    const staged = await stageFile(target.stagingName, "report bytes");

    const saved = await targets.commit(SENDER, target.targetId, staged);

    expect(target.name).toBe("report.pdf");
    expect(saved).toEqual({
      name: "report.pdf",
      path: path.join(downloads, "report.pdf"),
    });
    expect(await readFile(saved.path, "utf8")).toBe("report bytes");
    expect(await readdir(scratch)).toEqual([]);
  });

  it("puts a staged folder inside the picked folder, under a name that is free", async () => {
    await mkdir(path.join(downloads, "docs"));
    const target = targets.remember(SENDER, {
      kind: "directory",
      parentDirectory: downloads,
      name: "docs",
    });
    const staged = path.join(scratch, target.stagingName);
    await mkdir(path.join(staged, "nested"), { recursive: true });
    await writeFile(path.join(staged, "nested", "a.txt"), "a");

    const saved = await targets.commit(SENDER, target.targetId, staged);

    expect(saved).toEqual({
      name: "docs 2",
      path: path.join(downloads, "docs 2"),
    });
    expect(
      await readFile(path.join(downloads, "docs 2", "nested", "a.txt"), "utf8"),
    ).toBe("a");
  });

  it("spends a pick once, and only for the page that picked it", async () => {
    const target = pickFile("once.txt");
    const staged = await stageFile(target.stagingName, "x");

    await expect(
      targets.commit(SENDER + 1, target.targetId, staged),
    ).rejects.toThrow("was not picked");
    await targets.commit(SENDER, target.targetId, staged);
    await expect(
      targets.commit(SENDER, target.targetId, staged),
    ).rejects.toThrow("was not picked");
  });

  it("moves nothing but the copy staged under the pick's own name", async () => {
    const target = pickFile("stolen.txt");
    // A file the task already kept in scratch, a staged copy of ANOTHER pick,
    // the right name outside the data root, and a link under the right name.
    const kept = await stageFile("notes.txt", "notes");
    const other = await stageFile(pickFile("other.txt").stagingName, "other");
    const outside = path.join(root, target.stagingName);
    await writeFile(outside, "outside");

    for (const stagedPath of [kept, other, outside]) {
      await expect(
        targets.commit(SENDER, target.targetId, stagedPath),
      ).rejects.toThrow("not this download's staged copy");
    }

    const secret = path.join(root, "secret.txt");
    await writeFile(secret, "secret");
    const link = path.join(scratch, target.stagingName);
    await symlink(secret, link);
    await expect(targets.commit(SENDER, target.targetId, link)).rejects.toThrow(
      "not this download's staged copy",
    );

    expect(await readdir(downloads)).toEqual([]);
    expect(await readFile(kept, "utf8")).toBe("notes");
    expect(await readFile(secret, "utf8")).toBe("secret");
  });

  it("refuses a staged item of the other kind", async () => {
    const target = targets.remember(SENDER, {
      kind: "directory",
      parentDirectory: downloads,
      name: "docs",
    });
    const staged = await stageFile(target.stagingName, "x");

    await expect(
      targets.commit(SENDER, target.targetId, staged),
    ).rejects.toThrow("not a directory");
  });

  it("leaves a failed move's staged copy for discard to clear", async () => {
    // The folder the user picked is gone by the time the bytes arrive.
    const target = pickFile(path.join("missing", "report.pdf"));
    const staged = await stageFile(target.stagingName, "bytes");

    await expect(
      targets.commit(SENDER, target.targetId, staged),
    ).rejects.toThrow();
    await targets.discard(SENDER, target.targetId, staged);

    expect(await readdir(scratch)).toEqual([]);
  });

  it("removes only its own staged copy when a pick is given up", async () => {
    const target = pickFile("never.txt");
    const staged = await stageFile(target.stagingName, "partial");
    const kept = await stageFile("notes.txt", "notes");

    await targets.discard(SENDER, target.targetId, kept);
    expect(await readFile(kept, "utf8")).toBe("notes");

    const again = pickFile("never.txt");
    const stagedAgain = await stageFile(again.stagingName, "partial");
    await targets.discard(SENDER, again.targetId, stagedAgain);

    expect((await readdir(scratch)).sort()).toEqual(
      [path.basename(staged), "notes.txt"].sort(),
    );
    await expect(
      targets.commit(SENDER, again.targetId, stagedAgain),
    ).rejects.toThrow("was not picked");
  });
});
