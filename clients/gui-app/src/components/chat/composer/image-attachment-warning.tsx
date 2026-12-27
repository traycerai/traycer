export function ImageAttachmentWarning() {
  return (
    <output
      aria-live="polite"
      aria-atomic="true"
      className="mt-2 text-ui-xs text-destructive"
      data-testid="composer-image-unsupported-message"
    >
      Attached images are not supported by the selected model. Remove images or
      switch models.
    </output>
  );
}
