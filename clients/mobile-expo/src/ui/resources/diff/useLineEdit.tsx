import { getBasename } from "@/lib/path/cross-platform-path";
import type { GitChangedFile } from "@traycer/protocol/host/git-schemas";
import { useCallback } from "react";
import { useNavigator } from "../../shell/navigator";
import type { LineTap } from "../files/CodeView";
import { EditScreen } from "../files/FileScreen";
import type { Live } from "../read";

/**
 * Opens a changed file's editor at a tapped line. Null for a file whose change
 * isn't in the folder as it is now: a staged, merged or deleted one.
 */
export function useLineEdit(
  remote: Live | null,
  runningDir: string,
): (file: GitChangedFile) => LineTap | null {
  const navigator = useNavigator();
  return useCallback(
    (file) => {
      const inFolder = file.stage === "unstaged" || file.stage === "untracked";
      if (
        remote === null ||
        remote.unaryVersion("workspace.writeFile") === null ||
        !inFolder ||
        file.status === "deleted"
      )
        return null;
      return (line, column) =>
        navigator.push({
          title: getBasename(file.path),
          render: () => (
            <EditScreen
              remote={remote}
              workspacePath={runningDir}
              filePath={file.path}
              place={{ line, column }}
            />
          ),
        });
    },
    [navigator, remote, runningDir],
  );
}
