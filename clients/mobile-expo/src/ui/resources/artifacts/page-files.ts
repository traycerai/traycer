import { htmlArtifactZipName } from "@/lib/artifacts/html-artifact-download";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { HtmlArtifactVersion } from "@traycer/protocol/host/epic/html-artifact-versions";
import { call, type Remote } from "../../../live/directory/rpc";
import { toast } from "../../parts";
import type { Navigator } from "../../shell/navigator";
import { shareFile } from "../files/share";
import { readPieces } from "./objects";
import { storeZip } from "./stored";
import { openVersions } from "./versions";
import { zipRefusal } from "./zip";

export function canListPageVersions(remote: Remote): boolean {
  return remote.unaryVersion("epic.listHtmlArtifactVersions") !== null;
}

/** The versions of a page, to choose which one is on show. */
export function openPageVersions(
  go: Pick<Navigator, "present">,
  {
    remote,
    epicId,
    artifactId,
    isShown,
    onSelect,
  }: {
    readonly remote: Remote;
    readonly epicId: string;
    readonly artifactId: string;
    /** `null` while the latest is on show. */
    readonly isShown: ((version: HtmlArtifactVersion) => boolean) | null;
    readonly onSelect: (version: HtmlArtifactVersion | null) => void;
  },
): void {
  openVersions<HtmlArtifactVersion>(go, {
    load: (before) =>
      call(
        remote,
        "epic.listHtmlArtifactVersions",
        {
          epicId,
          artifactId,
          limit: 20,
          ...(before === null ? {} : { before }),
        },
        null,
      ),
    describe: ({ versionNumber, manifest }) => ({
      number: versionNumber,
      capturedAt: manifest.capturedAt,
    }),
    isShown,
    onSelect,
  });
}

/** Hands every file of a page to the system's share sheet as one ZIP. */
export async function sharePage(
  remote: Remote,
  epicId: string,
  title: string,
  manifest: ArtifactManifest,
  signal: AbortSignal,
): Promise<void> {
  const refusal = zipRefusal(manifest);
  if (refusal !== null) {
    toast({ message: refusal, tone: "error" });
    return;
  }
  toast({ message: "Preparing the ZIP…" });
  try {
    const archive = await storeZip(
      htmlArtifactZipName(title),
      Object.entries(manifest.files).map(([path, file]) => ({
        path,
        read: (take) => readPieces(remote, epicId, file, null, signal, take),
      })),
    );
    if (!signal.aborted) await shareFile(archive);
  } catch {
    if (signal.aborted) return;
    toast({
      message: "Couldn’t save this artifact. Please retry.",
      tone: "error",
    });
  }
}
