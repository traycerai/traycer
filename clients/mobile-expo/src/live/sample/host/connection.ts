import type { ComputerClient } from "../../../client";
import type { Remote } from "../../directory/rpc";

/** The computer's connection, or the sample's simulated one. */
export function connectionOf(computer: ComputerClient): Remote | null {
  return computer.remote ?? computer.simulated ?? null;
}
