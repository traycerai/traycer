import type { StatusChangeHandler } from "@traycer-clients/shared/host-transport/i-stream-session";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Loading } from "../appearance";
import { Empty } from "./controls";
import type { Live } from "./read";

interface Listener<T> {
  receive: (value: T) => void;
  failed: () => void;
  status: StatusChangeHandler;
}

export function Feed<T>({
  remote,
  start,
  sample,
  children,
}: {
  remote: Live | null;
  start: (source: Live, listener: Listener<T>) => { close: () => void };
  sample: () => T;
  children: (value: T, refresh: () => void) => ReactNode;
}) {
  const [data, setData] = useState<{ value: T } | "error" | null>(() =>
    remote === null ? { value: sample() } : null,
  );
  const [generation, setGeneration] = useState(0);
  const open = useEffectEvent(start);
  useEffect(() => {
    if (!remote || remote.signal.aborted) return;
    let active = true;
    let stream: { close: () => void } | undefined;
    function close() {
      active = false;
      stream?.close();
    }
    function failed() {
      if (active) setData("error");
    }
    remote.signal.addEventListener("abort", close);
    try {
      stream = open(remote, {
        receive(value) {
          if (active) setData({ value });
        },
        failed,
        status(state, _reason, _cause, continuity) {
          if (state === "closed") failed();
          if (active && state === "reconnecting" && continuity !== "held")
            setData(null);
        },
      });
    } catch {
      failed();
    }
    return () => {
      remote.signal.removeEventListener("abort", close);
      close();
    };
  }, [remote, generation]);
  function refresh() {
    if (remote === null) {
      setData({ value: sample() });
      return;
    }
    setData(null);
    setGeneration((n) => n + 1);
  }
  if (remote?.signal.aborted)
    return <Empty text="Reconnect to this computer." />;
  if (data === "error")
    return <Empty text="Couldn’t connect to this task." retry={refresh} />;
  if (!data) return <Loading label="Loading…" />;
  return children(data.value, refresh);
}
