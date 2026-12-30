import { installWindowSweepSuite } from "@/components/layout-editor/__tests__/layout-sweep-run";

/**
 * EVERY LAYOUT SETTING CHANGES A TASK'S WINDOW, in jsdom.
 *
 * Paired with `layout-settings-effect-sweep.test.tsx` (the sample workspace)
 * and `layout-settings-effect-sweep-page-census.test.tsx` (registries and the
 * real Settings > Layout page), with the shared sweep runner and disjoint
 * silence lists in `layout-sweep-run.ts`.
 */

installWindowSweepSuite("epic", "task window", null);
