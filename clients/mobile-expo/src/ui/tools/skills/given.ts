import * as DocumentPicker from "expo-document-picker";
import { Directory, File } from "expo-file-system";
import {
  isLeftOut,
  notASkill,
  readSkillDrop,
  type SkillDrop,
  type SkillFolderFile,
} from "@/lib/skill-store/skill-drop";

/** A `.zip` or a `SKILL.md` the person chose, read as a skill. Null when they chose none. */
export async function chooseSkillFile(): Promise<SkillDrop | null> {
  const chosen = await DocumentPicker.getDocumentAsync({
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (chosen.canceled) return null;
  const [{ name, uri }] = chosen.assets;
  const file = new File(uri);
  try {
    return readSkillDrop([{ kind: "file", name, bytes: await file.bytes() }]);
  } catch {
    return notASkill([name]);
  } finally {
    if (file.exists) file.delete();
  }
}

/** A skill folder the person chose. Null when they chose none. */
export async function chooseSkillFolder(): Promise<SkillDrop | null> {
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch {
    return null;
  }
  try {
    return readSkillDrop([
      { kind: "folder", name: folder.name, files: await filesIn(folder, "") },
    ]);
  } catch {
    return notASkill([folder.name]);
  }
}

/** What is never part of a skill is not walked: a `.git` folder can be large. */
async function filesIn(
  folder: Directory,
  prefix: string,
): Promise<readonly SkillFolderFile[]> {
  const files: SkillFolderFile[] = [];
  for (const entry of folder.list()) {
    if (isLeftOut(entry.name)) continue;
    const path = `${prefix}${entry.name}`;
    if (entry instanceof Directory)
      files.push(...(await filesIn(entry, `${path}/`)));
    else files.push({ path, bytes: await entry.bytes() });
  }
  return files;
}
