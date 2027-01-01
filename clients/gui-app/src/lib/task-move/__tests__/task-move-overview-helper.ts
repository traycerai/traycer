import {
  buildMoveOverview as buildMoveFacts,
  type MoveChoices,
  type MoveInputs,
} from "../task-move-facts";
import { formatMoveOverview } from "../task-move-overview";

export function buildMoveOverview(inputs: MoveInputs, choices: MoveChoices) {
  return formatMoveOverview(buildMoveFacts(inputs, choices), null);
}
