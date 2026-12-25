let starting = false;

/**
 * `HostReadinessController.startPageAwaitingHost`, for a reader outside
 * React. A render reads the controller itself.
 */
export function publishThisComputerStarting(next: boolean): void {
  starting = next;
}

export function readThisComputerStarting(): boolean {
  return starting;
}
