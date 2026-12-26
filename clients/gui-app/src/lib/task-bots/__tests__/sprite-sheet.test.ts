import { describe, expect, it } from "vitest";
import { spriteCellCrop } from "@/lib/task-bots/sprite-sheet";

describe("a sheet cell's crop", () => {
  it("places a cell by its column and row", () => {
    expect(spriteCellCrop(4, 2, 0)).toEqual({
      backgroundSize: "400% 200%",
      backgroundPosition: "0% 0%",
    });
    // The last cell of the first row, then the second cell of the second.
    expect(spriteCellCrop(4, 2, 3)?.backgroundPosition).toBe("100% 0%");
    expect(spriteCellCrop(5, 3, 6)?.backgroundPosition).toBe("25% 50%");
  });

  it("holds the one position an axis of a single cell has", () => {
    expect(spriteCellCrop(1, 3, 2)).toEqual({
      backgroundSize: "100% 300%",
      backgroundPosition: "0% 100%",
    });
  });

  it.each([8, -1, 1.5])(
    "answers none for cell %s of a 4 by 2 sheet",
    (cell) => {
      expect(spriteCellCrop(4, 2, cell)).toBeNull();
    },
  );
});
