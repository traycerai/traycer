import { registerSuccessorDeliveries } from "./mirrored-draft-delivery.fixture";

registerSuccessorDeliveries([
  "retires the successor after restart",
  "replays delivery after a failed ledger write",
  "keeps a third unsent edit",
]);
