import type { ComputerClient, Task } from "../../client";
import { Read } from "../resources/controls";
import { terminals } from "./terminals";
import { browsers } from "./browsers";
import { simulators } from "./simulators";
import { skills } from "./skills";
import { BrowserList, SimulatorList } from "./screens";
import { SkillList, TerminalList } from "./lists";
import {
  sampleTabs,
  sampleTerminals,
  sampleDevices,
  sampleSkills,
} from "./sample";

interface Props {
  computer: ComputerClient;
  task: Task;
  panel: "terminals" | "browsers" | "simulators" | "skills";
}

export function ToolPage({ computer, task, panel }: Props) {
  const { remote, name } = computer;
  const epicId = task.id;
  const key = JSON.stringify([remote?.hostId, remote?.userId, epicId, panel]);
  switch (panel) {
    case "terminals":
      return (
        <Read
          key={key}
          remote={remote}
          load={async (source) =>
            source === null
              ? sampleTerminals
              : terminals({ remote: source, epicId }, name)
          }
        >
          {(initial, refresh) => (
            <TerminalList
              computer={computer}
              epicId={epicId}
              initial={initial}
              refresh={refresh}
            />
          )}
        </Read>
      );
    case "browsers":
      return (
        <Read
          key={key}
          remote={remote}
          load={async (source) =>
            source === null ? sampleTabs : browsers({ remote: source, epicId })
          }
        >
          {(initial, refresh) => (
            <BrowserList
              computer={computer}
              epicId={epicId}
              initial={initial}
              refresh={refresh}
            />
          )}
        </Read>
      );
    case "simulators":
      return (
        <Read
          key={key}
          remote={remote}
          load={async (source) =>
            source === null
              ? sampleDevices
              : simulators({ remote: source, epicId })
          }
        >
          {(initial, refresh) => (
            <SimulatorList
              computer={computer}
              epicId={epicId}
              initial={initial}
              refresh={refresh}
            />
          )}
        </Read>
      );
    case "skills":
      return (
        <Read
          key={key}
          remote={remote}
          load={async (source) =>
            source === null ? sampleSkills : skills({ remote: source, epicId })
          }
        >
          {(initial, refresh) => (
            <SkillList
              computer={computer}
              epicId={epicId}
              initial={initial}
              refresh={refresh}
            />
          )}
        </Read>
      );
  }
}
