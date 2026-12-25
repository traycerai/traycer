import type { ComputerClient, Task } from "../../../client";
import { useNavigator } from "../../shell/navigator";
import { Simulator } from "./Simulator";
import { SimulatorList } from "./SimulatorList";

/** The task's Mobile simulators tab. */
export function SimulatorsPanel({
  computer,
  task,
}: {
  computer: ComputerClient;
  task: Task;
}) {
  const navigator = useNavigator();
  return (
    <SimulatorList
      computer={computer}
      taskId={task.id}
      // Over the whole app: a sheet would take the simulator's drags.
      onOpen={(opening) =>
        navigator.pushRoot({
          title: opening.request.target.name,
          render: () => (
            <Simulator
              computer={computer}
              taskId={task.id}
              first={{ opening }}
            />
          ),
        })
      }
    />
  );
}
