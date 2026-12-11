/**
 * One label/value row of a turn's details card. The card sits on the tooltip
 * surface (`bg-foreground text-background`), so the label is tinted off
 * `background`.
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
      <span className="text-background/65">{label}</span>
      <span className="font-medium">{value}</span>
    </div>
  );
}
