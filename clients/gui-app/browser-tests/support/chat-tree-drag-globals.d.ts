export type DragStepInput =
  | {
      readonly kind: "edge";
      readonly pointerY: number;
      readonly scrollPast: number;
    }
  | { readonly kind: "middle"; readonly pointerY: number }
  | { readonly kind: "keyboard"; readonly pointerY: null };

export interface DragStepResult {
  readonly outcome: "advanced" | "panel-gap" | "committed";
  readonly scrollTop: number;
  readonly scrollGeneration: number;
  readonly keyboardScroll: "offset" | "stationary" | null;
}

declare global {
  interface Window {
    __chatTreeDragProbe: {
      reparentRequests(): ReadonlyArray<{
        chatId: string;
        newParentId: string | null;
      }>;
      expand(id: string): void;
      collapse(id: string): void;
      armStep(input: DragStepInput): void;
      finishInput(): void;
      scrollGeneration(): number;
      stepResult(): Promise<DragStepResult>;
      stopStep(): void;
      frames(last: number): ReadonlyArray<Record<string, unknown>>;
    };
  }
}
