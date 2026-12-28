import { expect, it } from "vitest";
import {
  graphFeedRules,
  type GraphFeedState,
} from "@/lib/comm-graph/comm-graph-feed-state";

const cases: ReadonlyArray<{
  readonly state: GraphFeedState;
  readonly waits: boolean;
  readonly mayOwnMissingPlace: boolean;
  readonly retry: boolean;
}> = [
  { state: "loading", waits: true, mayOwnMissingPlace: true, retry: false },
  { state: "ready", waits: false, mayOwnMissingPlace: false, retry: false },
  {
    state: "failed-before-page",
    waits: false,
    mayOwnMissingPlace: true,
    retry: true,
  },
  {
    state: "failed-after-page",
    waits: true,
    mayOwnMissingPlace: true,
    retry: true,
  },
  { state: "withdrawn", waits: false, mayOwnMissingPlace: false, retry: false },
];

it.each(cases)(
  "applies the common picture, recovery and retry rule to $state",
  ({ state, ...rule }) => {
    expect(graphFeedRules[state]).toEqual(rule);
  },
);
