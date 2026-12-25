/** Whether a key press belongs to an input method still composing text. */
export function isImeComposingKeydown(event: KeyboardEvent): boolean {
  return (
    event.isComposing ||
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports post-compositionend IME Escape with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
    event.keyCode === 229
  );
}
