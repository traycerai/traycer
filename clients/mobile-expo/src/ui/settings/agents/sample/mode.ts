let open = false;
const listeners = new Set<() => void>();

/** Whether the sample's Settings is open, so pages must not see the sign-in. */
export function sampleIsOpen(): boolean {
  return open;
}

export function setSampleOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  for (const listener of Array.from(listeners)) listener();
}

export function onSampleOpen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
