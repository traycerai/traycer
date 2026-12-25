import {
  candidateWorkspaceFileRefsForAbsoluteLinkPath,
  candidateWorkspaceFileRefsForRelativeLinkPath,
  workspaceFileRefFromAbsoluteFilePath,
  workspaceFileRefFromLinkPath,
} from "@/components/epic-canvas/workspace-file/workspace-file-link-ref";
import { getBasename, isAbsolutePath } from "@/lib/path/cross-platform-path";
import { useEffect, useRef } from "react";
import { request } from "../../create/creation";
import { toast } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import type { Live } from "../read";
import { FileScreen } from "./FileScreen";

interface Place {
  readonly workspacePath: string;
  readonly filePath: string;
}

async function exists(remote: Live, place: Place) {
  try {
    const answer = await request(remote, "workspace.readFile", {
      workspacePath: place.workspacePath,
      filePath: place.filePath,
      maxBytes: 1,
    });
    return answer.content !== null;
  } catch {
    return false;
  }
}

/** All are asked at once, and the first in order that exists wins. */
async function firstExisting(remote: Live, places: readonly Place[]) {
  const answers = places.map((place) => exists(remote, place));
  for (const [index, answer] of answers.entries())
    if (await answer) return places[index];
  return null;
}

async function resolve(
  remote: Live,
  path: string,
  roots: readonly string[],
): Promise<Place | null> {
  if (!isAbsolutePath(path)) {
    const places = candidateWorkspaceFileRefsForRelativeLinkPath(
      remote.hostId,
      roots,
      path,
    );
    return places && firstExisting(remote, places);
  }
  const places = candidateWorkspaceFileRefsForAbsoluteLinkPath(
    remote.hostId,
    roots,
    path,
  );
  // An absolute path names one file, so it opens even when the check fails and
  // the file's own screen says what is wrong.
  return (
    (places && (await firstExisting(remote, places))) ??
    workspaceFileRefFromLinkPath(remote.hostId, roots, path) ??
    workspaceFileRefFromAbsoluteFilePath(remote.hostId, path)
  );
}

/**
 * Opens a file named by a link, from the folders the chat works in. A path
 * into a task's artifacts is not for here: open the artifact instead.
 */
export function useOpenFile(): (
  path: string,
  line: number | null,
  roots: readonly string[],
) => void {
  const navigator = useNavigator();
  const { computer } = useStage();
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current = -1;
    },
    [],
  );
  return (path, line, roots) => {
    const { remote } = computer;
    if (!remote) {
      toast({ message: "Couldn’t open link", tone: "error" });
      return;
    }
    const click = latest.current + 1;
    latest.current = click;
    void resolve(remote, path.trim(), roots).then((place) => {
      if (latest.current !== click) return;
      if (!place) {
        toast({ message: "Couldn’t open link", tone: "error" });
        return;
      }
      navigator.push({
        title: getBasename(place.filePath),
        render: () => (
          <FileScreen
            remote={remote}
            workspacePath={place.workspacePath}
            filePath={place.filePath}
            line={line}
          />
        ),
      });
    });
  };
}
