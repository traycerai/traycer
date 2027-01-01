import { it } from "vitest";
import { retrySuspended } from "./landing-composer-staged-placement-fixture";

it.for(["before", "at admission", "upload at admission"] as const)(
  "keeps the failure and Retry when a worktree suspends (%s)",
  (timing, { signal }) => retrySuspended(timing, signal),
);
