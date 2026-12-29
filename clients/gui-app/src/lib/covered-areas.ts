/**
 * The parts of the page the system covers right now, in CSS pixels from its top
 * left, as the installed iOS app's shell reports them. Unlike the safe area
 * they follow what is on screen: the iPhone Duo's clock takes more room while a
 * badge beside it shows music. Empty everywhere else.
 */
export interface CoveredArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

let areas: ReadonlyArray<CoveredArea> = [];
const listeners = new Set<() => void>();

export function setCoveredAreas(next: ReadonlyArray<CoveredArea>): void {
  areas = next;
  for (const listener of [...listeners]) listener();
}

export function readCoveredAreas(): ReadonlyArray<CoveredArea> {
  return areas;
}

export function subscribeToCoveredAreas(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
