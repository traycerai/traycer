import type { SegmentOption } from "@/components/layout-editor/regions/region-grammar";

export const USAGE_PROVIDER_LEVEL = {
  limitsLabel: "Usage limits",
  limitsDescription: "Automatic: uses the limits your provider reports.",
  limitsOptions: [
    { value: "automatic", label: "Automatic (recommended)" },
    { value: "choose", label: "Choose..." },
  ] as ReadonlyArray<SegmentOption>,
  limitsPickLabel: "Limits to draw",
  /**
   * What stands where the checklist would be when the provider has reported
   * nothing yet. Not an error: a provider is read lazily, so "no windows" is
   * the ordinary state of one nobody has used this session - and with nothing
   * to pick, `Automatic` is the only answer there is.
   */
  limitsEmpty: "No limits reported.",
};
