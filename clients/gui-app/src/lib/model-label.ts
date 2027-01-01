import type { GuiAgentModelOption } from "@traycer/protocol/host/index";
import {
  catalogServedStale,
  isClaudeDefaultModel,
  modelResolvedModel,
} from "@traycer/protocol/host/agent/gui/model-slug-resolution";

export function modelLabelForDisplay(
  model: Pick<GuiAgentModelOption, "harnessId" | "slug" | "label">,
): string {
  return isClaudeDefaultModel(model.harnessId, model.slug)
    ? "Default"
    : model.label;
}

/** Family and version in a Claude model id. A date after them is no version. */
const CLAUDE_MODEL_ID = /claude-([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?!\d)/;

/**
 * Claude's `default` with the model it runs on this account, such as
 * "Default (Opus 5.6)". The name comes from the id Claude resolves it to,
 * because the row's label can name another model. A retained list, or an id
 * with no name in it, names none.
 */
export function claudeDefaultLabel(model: GuiAgentModelOption): string {
  if (catalogServedStale([model])) return "Default";
  const match = CLAUDE_MODEL_ID.exec(modelResolvedModel(model) ?? "");
  if (match === null) return "Default";
  const [, family, major, minor] = match;
  const version = minor ? `${major}.${minor}` : major;
  return `Default (${family[0].toUpperCase()}${family.slice(1)} ${version})`;
}
