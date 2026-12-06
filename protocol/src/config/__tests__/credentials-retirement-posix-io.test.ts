import { testNamedSignOutIo } from "./credentials-retirement-io.fixture";
import { isWindows } from "./credentials-mutation-fixture";

testNamedSignOutIo(
  [
    "stage directory sync",
    "intent directory sync",
    "core directory sync",
    "core file sync",
    "receipt directory sync",
  ],
  isWindows,
);
