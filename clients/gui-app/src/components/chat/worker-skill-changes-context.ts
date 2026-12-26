import { createContext } from "react";
import {
  NO_WORKER_SKILL_CHANGES,
  type WorkerSkillChangesByTurn,
} from "./worker-skill-changes";

/** The workers' changes the tile above laid into its rows; none in a chat without. */
export const WorkerSkillChangesContext =
  createContext<WorkerSkillChangesByTurn>(NO_WORKER_SKILL_CHANGES);
