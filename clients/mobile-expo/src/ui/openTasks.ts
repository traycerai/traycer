import * as SecureStore from "expo-secure-store";
import type { ComputerClient, Task } from "../client";

// Store IDs only. A task gets a label and reappears only after the account can still read it.
const key = "lab.openTasks.v1";
function savedIds(remote: NonNullable<ComputerClient["remote"]>): Set<string> {
  try {
    const raw = SecureStore.getItem(key);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("account" in parsed) ||
      parsed.account !== remote.userId ||
      !("host" in parsed) ||
      parsed.host !== remote.hostId ||
      !("ids" in parsed) ||
      !Array.isArray(parsed.ids)
    )
      return new Set();
    return new Set(
      parsed.ids.filter((id): id is string => typeof id === "string"),
    );
  } catch {
    return new Set();
  }
}
export async function restoreOpenTasks(
  computer: ComputerClient,
): Promise<readonly Task[]> {
  if (!computer.remote) return (await computer.tasks()).slice(0, 3);
  const ids = savedIds(computer.remote);
  if (!ids.size) return [];
  return (await computer.tasks()).filter((task) => ids.has(task.id));
}
export function saveOpenTasks(
  computer: ComputerClient,
  tasks: readonly Task[],
) {
  const { remote } = computer;
  if (!remote) return;
  const value = JSON.stringify({
    account: remote.userId,
    host: remote.hostId,
    ids: tasks.slice(-20).map((t) => t.id),
  });
  void SecureStore.setItemAsync(key, value).catch(() => undefined);
}
