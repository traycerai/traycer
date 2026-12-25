import type { ReactNode } from "react";
import type { Task } from "../../client";
import { IconButton } from "./controls";
import { Guard } from "./Guard";
import { useNavigator } from "./navigator";
import { StageBar } from "./StageBar";
import { NeedsComputer } from "./Waiting";

/** A page of a task that is not one of its chats. */
export function TaskPage({
  task,
  title,
  children,
}: {
  task: Task;
  title: string;
  children: ReactNode;
}) {
  const go = useNavigator();
  return (
    <>
      <StageBar title={title}>
        <IconButton
          symbol="ellipsis"
          label="In this task"
          onPress={() => go.openPanel(task, "bots")}
        />
      </StageBar>
      <Guard key={task.id + title} name="This page">
        <NeedsComputer>{children}</NeedsComputer>
      </Guard>
    </>
  );
}
