import type { QueryClient } from "@tanstack/react-query";

interface Generation {
  value: number;
  readonly listeners: Set<() => void>;
}
const generations = new WeakMap<QueryClient, Generation>();

function generationFor(client: QueryClient): Generation {
  let generation = generations.get(client);
  if (generation === undefined) {
    generation = { value: 0, listeners: new Set() };
    generations.set(client, generation);
  }
  return generation;
}

export function indicatorGeneration(client: QueryClient): number {
  return generationFor(client).value;
}

export function subscribeIndicatorGeneration(
  client: QueryClient,
  listener: () => void,
): () => void {
  const generation = generationFor(client);
  generation.listeners.add(listener);
  return () => {
    generation.listeners.delete(listener);
  };
}

export function advanceIndicatorGeneration(client: QueryClient): void {
  const generation = generationFor(client);
  generation.value += 1;
  for (const listener of generation.listeners) listener();
}
