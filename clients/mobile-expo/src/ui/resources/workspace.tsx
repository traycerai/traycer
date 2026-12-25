import { Changes } from "./diff/Changes";
import { Files } from "./files/FileTree";
import { OnTaskComputer } from "./files/TaskComputer";
import type { Source } from "./read";

export function WorkspaceFiles({
  remote,
  task,
  git,
}: Source & { git: boolean }) {
  return (
    <OnTaskComputer remote={remote} task={task}>
      {(owner) =>
        git ? (
          <Changes key={owner?.hostId} remote={owner} task={task} />
        ) : (
          <Files key={owner?.hostId} remote={owner} task={task} />
        )
      }
    </OnTaskComputer>
  );
}
