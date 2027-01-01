import { it } from "vitest";
import { refuseAfterResting } from "./landing-composer-staged-placement-fixture";

it.for([
  { edit: false, clear: false },
  { edit: true, clear: false },
  { edit: false, clear: true },
  { edit: true, clear: true },
])(
  "keeps the credit refusal beside an older record (edit $edit, clear $clear)",
  (press, { signal }) => refuseAfterResting(press, signal),
);
