import type { ComputerClient, Task } from "../../client";
import { Artifacts } from "./artifacts";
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
  const key = JSON.stringify([
    computer.remote?.hostId,
    computer.remote?.userId,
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
    case "artifacts":
      return <Artifacts key={key} {...props} comments={panel === "comments"} />;
    case "sharing":
      return <Sharing key={key} {...props} />;
  }
}
