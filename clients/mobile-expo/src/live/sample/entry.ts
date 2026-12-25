import { Settings } from "react-native";
import type { Client } from "../../client";
import { demo, example } from "../../demo";
import { stressWorkspace } from "./stress";
import { sampleClient, type SampleWorkspace } from "./workspace";

/** The performance workspace, with the ordinary sample's tasks in it too. */
function everything(): SampleWorkspace {
  const shown = example();
  const stress = stressWorkspace();
  const own = new Set(shown.tasks.map(({ id }) => id));
  return {
    ...stress,
    tasks: [...stress.tasks, ...shown.tasks],
    chats: (taskId) => (own.has(taskId) ? shown : stress).chats(taskId),
  };
}

/** The app launched with `-LabStress 1` opens the full workspace. */
export const sample: Client =
  Settings.get("LabStress") === undefined || Settings.get("LabStress") === null
    ? demo
    : sampleClient(true, everything);
