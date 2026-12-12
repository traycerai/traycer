import { renderHook } from "@testing-library/react";
import {
  useWorkerListOpen,
  type WorkerList,
} from "../working-agents-open-store";

/** The chat's open worker list right now, as a mounted reader sees it. */
export function workerListOpen(chatId: string): WorkerList | null {
  const view = renderHook(() => useWorkerListOpen(chatId));
  const open = view.result.current;
  view.unmount();
  return open;
}
