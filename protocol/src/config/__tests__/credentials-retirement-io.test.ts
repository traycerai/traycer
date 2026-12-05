import { testNamedSignOutIo } from "./credentials-retirement-io.fixture";

testNamedSignOutIo(
  [
    "orphan scan",
    "stage create",
    "stage close",
    "stage write",
    "intent replace",
    "stage rename",
    "receipt replace",
  ],
  false,
);
