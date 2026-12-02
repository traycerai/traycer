/** Its keys are parameters only sources outside the scan roots give a host id. */
export class AnswerBook {
  private readonly answers = new Map<string, number>();
  private readonly notes = new Map<string, number>();

  remember(key: string): void {
    this.answers.set(key, 1);
  }

  note(key: string): void {
    this.notes.set(key, 1);
  }
}
