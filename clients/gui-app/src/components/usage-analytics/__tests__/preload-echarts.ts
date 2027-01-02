import { beforeAll } from "vitest";
import { eChartsChart } from "@/components/late-parts";

// The chart placeholder already has the chart's test ID. Tests that read
// plotted values or use image export need the renderer itself.
beforeAll(() => eChartsChart.preload());
