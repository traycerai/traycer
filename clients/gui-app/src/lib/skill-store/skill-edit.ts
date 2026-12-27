import {
  decodeBase64,
  encodeBase64,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { skillFilesSchema, type SkillVersion } from "./skill-store-answers";
import { readSkillStore, type SkillStoreCaller } from "./skill-store-call";
import { readSkillDrop } from "./skill-drop";

/**
 * Every file of `version` as an edit sends it, with `texts`, by their paths, in
 * place of the ones they are of: the store takes a skill's text whole. It
 * throws for a `SKILL.md` that no agent could read.
 */
export async function editedFiles(
  caller: SkillStoreCaller,
  skillId: string,
  { version, files }: SkillVersion,
  texts: ReadonlyMap<string, string>,
): Promise<readonly { readonly path: string; readonly content: string }[]> {
  const sha256 = [
    ...new Set(
      files.filter(({ path }) => !texts.has(path)).map((file) => file.sha256),
    ),
  ];
  const read =
    sha256.length === 0
      ? []
      : (
          await readSkillStore(
            caller,
            "files",
            { skillId, version, sha256 },
            skillFilesSchema,
          )
        ).files;
  const kept = new Map(read.map((file) => [file.sha256, file.content]));
  const skill = readSkillDrop([
    {
      kind: "folder",
      name: skillId,
      files: files.map((file) => {
        const text = texts.get(file.path);
        if (text !== undefined)
          return { path: file.path, bytes: new TextEncoder().encode(text) };
        const content = kept.get(file.sha256);
        if (content === undefined) throw new Error();
        return { path: file.path, bytes: decodeBase64(content) };
      }),
    },
  ]);
  if (skill.kind !== "skill")
    throw new Error(
      skill.kind === "too-large"
        ? "The skill is too large."
        : "SKILL.md has to start with a name and a description between two lines of ---.",
    );
  return skill.files.map(({ path, bytes }) => ({
    path,
    content: encodeBase64(bytes),
  }));
}
