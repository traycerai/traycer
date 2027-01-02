import { createContext } from "react";
import type { TaskHome } from "@/components/environments/task-environment-context";

export const SandboxPlacementContext = createContext<{
  home: TaskHome;
  open: ((name: string) => void) | null;
} | null>(null);
