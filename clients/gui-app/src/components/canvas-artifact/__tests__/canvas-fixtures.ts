import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import { FakePeer } from "./canvas-peer-test-support";

export const ARTIFACT_ID = "artifact-1";

export interface CanvasFixtureFile {
  readonly pages: readonly { readonly id: string; readonly name: string }[];
  readonly boards: Readonly<
    Record<
      string,
      {
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
        readonly page?: string;
        readonly title?: string;
      }
    >
  >;
  readonly notes: Readonly<
    Record<
      string,
      {
        readonly type: "sticky";
        readonly x: number;
        readonly y: number;
        readonly text: string;
        readonly page?: string;
      }
    >
  >;
  readonly order: readonly string[];
}

/** The canvas as a server sends it. */
export function snapshotFromFixture({
  pages,
  boards,
  notes,
  order,
}: CanvasFixtureFile): CanvasLayoutSnapshot {
  const pos = (index: number): string => String(index).padStart(2, "0");
  return {
    v: 1,
    title: "Study",
    pages: pages.map((page, index) => ({ ...page, pos: pos(index) })),
    boards: Object.fromEntries(
      order.map((path, index) => [path, { ...boards[path], pos: pos(index) }]),
    ),
    notes,
    order,
    extra: {},
  };
}

/** The product's store, open on a fake peer that answers when a test says so. */
export class FixtureCanvasStore extends RecordsCanvasLayoutStore {
  readonly peer = new FakePeer(1, "computer");

  constructor(file: CanvasFixtureFile) {
    super("epic-1", ARTIFACT_ID);
    this.setPeer(this.peer);
    this.peer.last.snapshot(snapshotFromFixture(file), 1, 0);
  }

  /** Someone else changes the canvas, which already has this person's edits. */
  changeElsewhere(
    change: (layout: CanvasLayoutSnapshot) => CanvasLayoutSnapshot,
  ): void {
    this.peer.last.snapshot(
      change(this.getLatestLayout()),
      1,
      this.peer.last.edits().length,
    );
  }
}

export function storeFromFixture(file: CanvasFixtureFile): FixtureCanvasStore {
  return new FixtureCanvasStore(file);
}
