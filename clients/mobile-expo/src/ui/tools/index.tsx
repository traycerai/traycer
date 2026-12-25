import type { ComputerClient, Task } from "../../client";
import { BrowsersPanel } from "./browser";
import { SimulatorsPanel } from "./simulator";
import { TerminalsPanel } from "./terminal";

interface Props {
  computer: ComputerClient;
  task: Task;
  panel: "terminals" | "browsers" | "simulators";
}

export function ToolPage({ computer, task, panel }: Props) {
  switch (panel) {
    case "terminals":
      return <TerminalsPanel computer={computer} task={task} />;
    case "browsers":
      return <BrowsersPanel computer={computer} task={task} />;
    case "simulators":
      return <SimulatorsPanel computer={computer} task={task} />;
  }
}
