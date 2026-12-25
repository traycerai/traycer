import type { ComputerClient, Task } from "../../client";
import { connectionOf } from "../../live/sample/host/connection";
import { ArtifactList } from "./artifacts/list/ArtifactList";
import { CommentPanel } from "./comments/CommentPanel";
import { PullRequests } from "./pull-requests";
import { Sharing } from "./sharing";
import { WorkspaceFiles } from "./workspace";

interface Props {
  computer: ComputerClient;
  task: Task;
  panel:
    | "file-tree"
    | "git-diff"
    | "pull-requests"
    | "artifacts"
    | "comments"
    | "sharing";
}

export function ResourcePage({ computer, task, panel }: Props) {
  const props = { remote: computer.remote, task };
  const connection = connectionOf(computer);
  const key = JSON.stringify([
    connection?.hostId,
    connection?.userId,
    task.id,
    panel,
  ]);
  switch (panel) {
    case "git-diff":
    case "file-tree":
      return <WorkspaceFiles key={key} {...props} git={panel === "git-diff"} />;
    case "pull-requests":
      return <PullRequests key={key} {...props} />;
    case "comments":
      return <CommentPanel key={key} remote={connection} task={task} />;
    case "artifacts":
      return <ArtifactList key={key} remote={connection} task={task} />;
    case "sharing":
      return <Sharing key={key} {...props} />;
  }
}
