import { create } from "zustand";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

interface PreparingDelivery {
  readonly mountToken: symbol;
  readonly stage: StagedSandbox;
  readonly openingId: string | undefined;
}

/** A remounted driver must see the old mount release its send, even when
 * the opening and target match. The owner ignores its own release. */
export const usePreparingDeliveries = create<
  ReadonlyMap<string, PreparingDelivery>
>(() => new Map());
