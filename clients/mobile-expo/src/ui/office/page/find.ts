import type { TileFindAdapter } from "@/stores/tile-find";

let current: TileFindAdapter | null = null;

export const find = {
  attach(adapter: TileFindAdapter) {
    current = adapter;
    return () => {
      if (current === adapter) current = null;
    };
  },
  current: () => current,
};
