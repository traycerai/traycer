import {
  HostRequestAbortedError,
  mayHaveReachedHost,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
import { toast } from "../../../shell/toast";

/** Says a computer's call failed, or that nobody can tell whether it did. */
export function sayFailed(error: unknown, fallback: string) {
  if (error instanceof HostRequestAbortedError) return;
  toast(
    mayHaveReachedHost(error)
      ? { message: HOST_UNKNOWN_OUTCOME_NOTICE }
      : { message: fallback, tone: "error" },
  );
}
