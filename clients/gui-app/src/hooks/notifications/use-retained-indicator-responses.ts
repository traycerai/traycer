import { shallow } from "zustand/shallow";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useMemo, useState } from "react";
import { useIndicatorGeneration } from "@/hooks/notifications/use-indicator-generation";
import type { HostNotificationsIndicatorStateResponse } from "@traycer/protocol/host/notifications/contracts";

type Response = HostNotificationsIndicatorStateResponse;
type Retained = ReadonlyMap<string, Response>;
interface Memory {
  readonly generation: number;
  readonly visible: boolean;
  readonly latest: Retained;
  readonly fallback: Retained;
}

/** Hold only exact query-key answers across a hidden interval. New keys must
 * behave like new keys on a visible surface, including unanswered chunks. */
export function useRetainedIndicatorResponses(input: {
  readonly keys: readonly string[];
  readonly responses: readonly (Response | undefined)[];
  readonly visible: boolean;
  readonly authorized: boolean;
}): readonly (Response | undefined)[] {
  const generation = useIndicatorGeneration();
  const [memory, setMemory] = useState<Memory>(() => ({
    generation,
    visible: input.visible,
    latest: new Map(),
    fallback: new Map(),
  }));
  const snapshot = useMemo(() => {
    if (memory.generation !== generation) {
      return {
        responses: input.visible ? input.responses : [],
        memory: {
          generation,
          visible: input.visible,
          latest: new Map(),
          fallback: new Map(),
        },
      };
    }
    if (!input.visible) {
      if (
        !input.authorized &&
        (memory.latest.size > 0 || memory.fallback.size > 0)
      ) {
        return {
          responses: [],
          memory: {
            generation,
            visible: false,
            latest: new Map(),
            fallback: new Map(),
          },
        };
      }
      return {
        responses: [],
        memory: memory.visible
          ? {
              generation,
              visible: false,
              latest: memory.latest,
              fallback: memory.latest,
            }
          : memory,
      };
    }
    const fallback = memory.visible ? memory.fallback : memory.latest;
    const latest = new Map<string, Response>();
    const pending = new Map<string, Response>();
    const responses = input.keys.map((key, index) => {
      const actual = input.responses[index];
      const held = input.authorized ? fallback.get(key) : undefined;
      const data = actual ?? held;
      if (input.authorized && data !== undefined) latest.set(key, data);
      if (actual === undefined && held !== undefined) pending.set(key, held);
      return data;
    });
    const same =
      memory.visible &&
      sameEntries(memory.latest, latest) &&
      sameEntries(memory.fallback, pending);
    return {
      responses,
      memory: same
        ? memory
        : { generation, visible: true, latest, fallback: pending },
    };
  }, [
    input.keys,
    input.responses,
    input.visible,
    input.authorized,
    memory,
    generation,
  ]);
  if (snapshot.memory !== memory) setMemory(snapshot.memory);
  return useStableValue(snapshot.responses, shallow);
}

function sameEntries(left: Retained, right: Retained): boolean {
  return (
    left.size === right.size &&
    [...right].every(([key, value]) => left.get(key) === value)
  );
}
