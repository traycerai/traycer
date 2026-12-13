import {
  EpicStateStreamClient,
  type EpicStateSnapshotFrame,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import { TASK_SKILLS_FOLDER } from "@traycer/protocol/host/epic/skills";
import { RecordIndex } from "../resources/records";
import { read, snapshot, type ReadContext } from "./read";

export interface Skill {
  id: string;
  name: string;
  sha256: string;
  createdAt: number;
}

type Artifact = EpicStateSnapshotFrame["artifactRecords"][number];

export async function skills(ctx: ReadContext): Promise<Skill[]> {
  const frame = await snapshot<EpicStateSnapshotFrame>(
    ctx.remote.signal,
    (accept, fail) =>
      new EpicStateStreamClient({
        wsStreamClient: ctx.remote.streamClient,
        epicId: ctx.epicId,
        resumeProvider: () => null,
        callbacks: {
          onSnapshot: accept,
          onConnectionStatus(status) {
            if (status === "closed") fail();
          },
          onResumed: fail,
          onDelta: () => {},
          onTrustChanged: () => {},
        },
      }),
  );
  const byId = new Map<string, Artifact>();
  for (const artifact of new RecordIndex(frame).view().artifacts)
    byId.set(artifact.id, artifact);
  const result: Skill[] = [];
  for (const file of byId.values()) {
    if (file.kind !== "file") continue;
    let path = file.relativePath ?? file.folderName;
    let parent = file.parentId;
    // Only three path segments can make up a skill. Invalid chains, cycles
    // and missing parents can never resolve to this exact depth.
    while (parent !== null && path.split("/").length < 3) {
      const ancestor = byId.get(parent);
      if (!ancestor || ("layout" in ancestor && ancestor.layout === "file"))
        break;
      const segment =
        "relativePath" in ancestor
          ? (ancestor.relativePath ?? ancestor.folderName)
          : ancestor.folderName;
      path = segment + "/" + path;
      parent = ancestor.parentId;
    }
    const [folder, name, leaf, extra] = path.split("/");
    if (
      parent !== null ||
      folder !== TASK_SKILLS_FOLDER ||
      !name ||
      name === "." ||
      name === ".." ||
      leaf !== "SKILL.md" ||
      extra !== undefined
    )
      continue;
    result.push({
      name,
      id: file.id,
      sha256: file.object.sha256,
      createdAt: file.createdAt,
    });
  }
  return result.sort(
    (a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name),
  );
}

export async function skillText(ctx: ReadContext, skill: Skill) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const source = await read(ctx, "epic.readArtifactObject", {
      epicId: ctx.epicId,
      sha256: skill.sha256,
      want: { kind: "text" },
    });
    if (source.kind === "text") return source.text;
    if (source.kind !== "downloading") break;
  }
  throw new Error("Unavailable");
}

export function skillSummary(text: string) {
  const header =
    /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const fields = header?.[1].split(/\r?\n/) ?? [];
  const body = text.slice(header?.[0].length ?? 0).trimStart();
  function field(key: string) {
    const at = fields.findIndex((line) => line.startsWith(key + ":"));
    if (at < 0) return "";
    const value = fields[at].slice(key.length + 1).trim();
    if (!/^[|>][1-9]?[+-]?[1-9]?$/.test(value))
      return value.replace(/^(["'])(.*)\1$/, "$2");
    const lines = [];
    for (const line of fields.slice(at + 1)) {
      if (/^\S/.test(line)) break;
      if (line.trim()) lines.push(line.trim());
    }
    return lines.join(" ");
  }
  const heading = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/m.exec(
    body.split(/\r?\n/, 1)[0],
  )?.[1];
  return {
    title: heading ?? field("name"),
    description: field("description"),
    body,
  };
}
