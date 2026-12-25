import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { BorrowedComputer, ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import type { Remote } from "./authority";

/**
 * How long another computer stays connected after its last use, so a call on
 * its way ends and the next screen about it opens at once.
 */
const LINGER_MS = 60_000;

/** `release` ends the use of it a little later. */
async function borrow(
  computer: ComputerClient,
  hostId: string,
): Promise<BorrowedComputer> {
  if (computer.borrow === undefined)
    throw new Error("This computer isn’t reachable.");
  const borrowed = await computer.borrow(hostId);
  return {
    computer: borrowed.computer,
    release: () => {
      setTimeout(borrowed.release, LINGER_MS);
    },
  };
}

/** A computer's connection, for a call that starts now. */
export async function remoteOf(
  computer: ComputerClient,
  hostId: string,
): Promise<Remote> {
  if (computer.remote?.hostId === hostId) return computer.remote;
  const { computer: owner, release } = await borrow(computer, hostId);
  release();
  if (!owner.remote) throw new Error("This computer isn’t reachable.");
  return owner.remote;
}

interface Connection {
  client: ComputerClient | null;
  error: boolean;
}

/** The computer a terminal lives on, connected to while the caller is mounted. */
export function useOwner(computer: ComputerClient, hostId: string) {
  const here = computer.remote?.hostId === hostId;
  const [found, setFound] = useState<Connection>({
    client: null,
    error: false,
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (here) return;
    let left = false;
    let release: (() => void) | null = null;
    setFound({ client: null, error: false });
    void borrow(computer, hostId).then(
      (borrowed) => {
        if (left) borrowed.release();
        else {
          release = borrowed.release;
          setFound({ client: borrowed.computer, error: false });
        }
      },
      () => {
        if (!left) setFound({ client: null, error: true });
      },
    );
    return () => {
      left = true;
      release?.();
    };
  }, [computer, hostId, here, attempt]);
  return {
    owner: here ? computer : found.client,
    unreachable: !here && found.error,
    retry: () => setAttempt((count) => count + 1),
  };
}

const nothing = () => () => undefined;

/** The names of the person's computers, read only while `wanted`. */
export function useHostNames(computer: ComputerClient, wanted: boolean) {
  const directory =
    computer.accountReads && computer.remote ? hostDirectory(computer) : null;
  const hosts = useSyncExternalStore(
    wanted && directory ? directory.subscribe : nothing,
    () => directory?.getSnapshot().hosts,
  );
  return useMemo(
    () => new Map(hosts?.map((host) => [host.hostId, host.name])),
    [hosts],
  );
}
