import { useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import type { A2aReviewQueueView } from "@/lib/a2a-review/a2a-review-queue-view";
import type { ComputerClient } from "../../client";
import { toast } from "../parts";
import { ReviewDesk } from "./desk";
import { queueOf } from "./queue";

/**
 * A review of one environment's queue, which ends when the caller unmounts. It
 * reads only while `awake` and while the app is in front.
 */
export function useDesk(
  computer: ComputerClient,
  environmentId: string,
  awake: boolean,
): ReviewDesk {
  const queue = useMemo(() => queueOf(computer), [computer]);
  const [desk] = useState(
    () =>
      new ReviewDesk(queue, environmentId, () =>
        toast({ message: "Couldn’t save your decision.", tone: "error" }),
      ),
  );
  useEffect(() => {
    desk.open();
    return () => desk.close();
  }, [desk]);
  useEffect(() => {
    desk.wake(awake);
    const app = AppState.addEventListener("change", (next) =>
      desk.wake(awake && next === "active"),
    );
    return () => app.remove();
  }, [desk, awake]);
  useEffect(() => desk.use(queue), [desk, queue]);
  return desk;
}

/** Why the queue cannot be shown. */
export function queueProblem(
  view: Exclude<A2aReviewQueueView, { kind: "ready" | "loading" }>,
): string {
  switch (view.kind) {
    case "error":
      return "Couldn’t load the queue.";
    case "computer-needed":
    case "no-host":
      return "Your computer isn’t connected.";
    case "unsupported":
      return "Update Traycer on this computer to review messages.";
    case "refused":
      return view.reason === "not_admin"
        ? "You’re not an admin of this environment."
        : "This is a team computer. Open the queue on your own computer to review messages.";
  }
}
