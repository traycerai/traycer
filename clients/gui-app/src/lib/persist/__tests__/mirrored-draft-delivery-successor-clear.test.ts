import { registerSuccessorDeliveries } from "./mirrored-draft-delivery.fixture";

registerSuccessorDeliveries([
  "keeps a saved owner across Clear and restart",
  "preserves the saved owner through an unread preferences file",
  "keeps a saved owner across repeated Clears with an unread send ledger",
  "keeps the dispatch route while the owner ACK is delayed across Clear",
]);
