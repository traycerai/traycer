/**
 * One label/value row of a turn's details card. The card sits on the tooltip
 * surface (`bg-foreground text-background`), so the label is tinted off
 * `background`. A value too long for the row - a profile label or a model
 * name with no spaces - wraps under itself rather than pushing the row wider
 * than its card.
 */
export function AssistantMetaRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="shrink-0 text-background/65">{label}</span>
      <span className="min-w-0 text-right font-medium wrap-break-word">
        {value}
      </span>
    </div>
  );
}
