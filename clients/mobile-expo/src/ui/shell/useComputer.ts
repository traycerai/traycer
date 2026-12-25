import { addNetworkStateListener } from "expo-network";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Account, Computer, ComputerClient } from "../../client";
import { AccountError } from "../../live/account-error";
import { whileForeground } from "../../live/directory/foreground";
import { orderHosts } from "../startup";
import type { Trouble } from "./frame-context";
import { toast } from "./toast";

/** The reference says nothing about a start that takes less than this. */
const PATIENCE_MS = 15_000;
/** How long one may take while something else is on screen meanwhile. */
const UNHURRIED_MS = 45_000;
/** How often the reference reads the list of computers again. */
const RETRY_MS = 60_000;
/** One refused read is often a passing fault, so these come before a word. */
const QUIET_RETRIES_MS = [2_000, 8_000];

interface Held {
  client: ComputerClient;
  /** Null for Traycer cloud, which stands in while no computer answers. */
  hostId: string | null;
}

/**
 * Connects to the computer this phone last worked through, or else to the
 * first that answers, and again whenever that connection ends for good. The
 * previous computer stays in place until the next one answers, so a drop
 * never empties the screen. While none answers, Traycer cloud stands in and
 * `trouble` says why.
 */
export function useComputer({
  account,
  preferred,
}: {
  account: Account;
  preferred: string | null;
}) {
  const [held, setHeld] = useState<Held | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [wanted, want] = useState<Computer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = useRef<Held | null>(null);
  const last = useRef(preferred);
  const busy = useRef(false);
  const failedReads = useRef(0);
  useEffect(
    () => () => {
      current.current?.client.dispose();
      current.current = null;
    },
    [account],
  );

  useEffect(() => {
    let active = true;
    let stopWatching: () => void = () => undefined;
    const again = () => setAttempt((count) => count + 1);
    const hold = (next: Held) => {
      const before = current.current;
      current.current = next;
      setHeld(next);
      before?.client.dispose();
    };
    /** Whether cloud took over just now. */
    const standIn = () => {
      if (current.current?.hostId === null) return false;
      const cloud = account.cloud();
      if (cloud) hold({ client: cloud, hostId: null });
      return !!cloud;
    };
    // With pages on screen there is time to wait for a slow computer.
    const patience = wanted || !current.current ? PATIENCE_MS : UNHURRIED_MS;
    async function start() {
      const list = await account.computers();
      failedReads.current = 0;
      if (!active) return;
      const candidates = orderHosts(
        list.filter((item) => item.connectable),
        wanted?.hostId ?? last.current,
      ).filter((item) => !wanted || item.hostId === wanted.hostId);
      let refusal: Trouble | null = null;
      let slow = false;
      for (const { hostId } of candidates) {
        let client: ComputerClient;
        try {
          client = await account.connect(hostId);
        } catch (error) {
          if (!active) return;
          const code = error instanceof AccountError ? error.code : null;
          if (code === "signed-out" || code === "offline") throw error;
          if (code === "host-too-old") refusal = { kind: code, reason: null };
          continue;
        }
        const next = { client, hostId };
        if (!active) {
          client.dispose();
          return;
        }
        // With nothing on screen to keep, pages can start on this one now.
        if (!current.current) hold(next);
        const outcome = await answered(client, patience);
        const waited = current.current === next;
        if (!active || outcome !== "connected") {
          if (!waited) client.dispose();
          if (!active) return;
          refusal = client.remote?.connection.get().refusal ?? refusal;
          if (outcome === "slow") {
            slow = true;
            if (waited) standIn();
          }
          continue;
        }
        if (!waited) hold(next);
        last.current = hostId;
        setTrouble(null);
        stopWatching = watchLoss(client, again);
        return;
      }
      if (wanted) {
        toast({
          message: `Couldn’t connect to ${wanted.name}.`,
          tone: "error",
        });
        want(null);
        return;
      }
      // One that was only slow gets a longer try at once, behind the cloud.
      standIn();
      if (
        slow &&
        patience === PATIENCE_MS &&
        current.current?.hostId === null
      ) {
        const soon = setTimeout(again, 1_000);
        stopWatching = () => clearTimeout(soon);
      }
      setTrouble(
        refusal ?? {
          kind: list.length ? "unreachable" : "no-computer",
          reason: null,
        },
      );
    }
    busy.current = true;
    start()
      .catch((error: unknown) => {
        if (!active) return;
        // `signed-out` is one refused read. A sign-in that has really ended
        // closes this account's whole app.
        const offline =
          error instanceof AccountError && error.code === "offline";
        const wait = offline
          ? undefined
          : QUIET_RETRIES_MS[failedReads.current++];
        if (wait !== undefined) {
          const soon = setTimeout(again, wait);
          stopWatching = () => clearTimeout(soon);
          return;
        }
        standIn();
        setTrouble({ kind: "offline", reason: null });
      })
      .finally(() => {
        if (active) busy.current = false;
      });
    return () => {
      active = false;
      stopWatching();
    };
  }, [account, preferred, wanted, attempt]);

  const retry = useCallback(() => {
    setTrouble(null);
    want(null);
    setAttempt((count) => count + 1);
  }, []);
  // Tries again by itself too: every minute, on the return to the app, and as
  // soon as the phone is back on a network.
  useEffect(() => {
    if (!trouble || trouble.kind === "app-too-old") return;
    const again = () => {
      if (!busy.current) setAttempt((count) => count + 1);
    };
    const stop = whileForeground(again, RETRY_MS);
    const network = addNetworkStateListener((state) => {
      if (state.isInternetReachable && trouble.kind === "offline") again();
    });
    return () => {
      stop();
      network.remove();
    };
  }, [trouble]);

  return {
    computer: held?.client ?? null,
    hostId: held?.hostId ?? null,
    trouble,
    retry,
    choose: useCallback((next: Computer) => {
      if (next.hostId === current.current?.hostId) return;
      setTrouble(null);
      want(next);
    }, []),
  };
}

type Outcome = "connected" | "lost" | "slow";
function answered(client: ComputerClient, within: number): Promise<Outcome> {
  if (!client.remote) return Promise.resolve("connected");
  const { connection } = client.remote;
  return new Promise((resolve) => {
    const settle = (outcome: Outcome) => {
      clearTimeout(timer);
      stop();
      resolve(outcome);
    };
    const check = () => {
      const { state } = connection.get();
      if (state === "connected" || state === "lost") settle(state);
    };
    const timer = setTimeout(() => settle("slow"), within);
    const stop = connection.subscribe(check);
    check();
  });
}
function watchLoss(client: ComputerClient, onLost: () => void) {
  const connection = client.remote?.connection;
  if (!connection) return () => undefined;
  const check = () => {
    if (connection.get().state === "lost") onLost();
  };
  const stop = connection.subscribe(check);
  check();
  return stop;
}
