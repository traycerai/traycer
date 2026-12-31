// Auto compares views before planning. Use only the grid arithmetic because
// walkability, flood fills and fittings fill the grid without resizing it.
import { OFFICE_TILE } from "@/lib/comm-graph/office/office-types";
import { officeFloorGrid } from "@/lib/comm-graph/office/office-layout";
import type { OfficeMeasureFn } from "@/lib/comm-graph/office/views/office-view";

export const measureFloor: OfficeMeasureFn = (input) => {
  const grid = officeFloorGrid(input.agents, input.previous ?? input.draft);
  return { width: grid.cols * OFFICE_TILE, height: grid.rows * OFFICE_TILE };
};
