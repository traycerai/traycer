interface ReadingPosition {
  readonly top: number;
  readonly scroll: number;
}

export interface ViewportResult {
  readonly before: readonly ReadingPosition[];
  readonly after: readonly ReadingPosition[];
  readonly retained: boolean;
  readonly ownsSuccessor: boolean;
  readonly repairAppended: boolean;
  readonly atomEdge: boolean;
  readonly indexMiss: boolean;
}

export interface ViewportProbeWindow extends Window {
  artifactHandoffViewport?: {
    readonly ready: () => boolean;
    readonly run: () => Promise<ViewportResult>;
  };
}
