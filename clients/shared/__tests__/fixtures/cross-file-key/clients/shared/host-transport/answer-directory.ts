/** Its key is a parameter only a caller in another file gives a host id. */
export class AnswerDirectory {
  private readonly answers = new Map<string, number>();

  remember(key: string): void {
    this.answers.set(key, 1);
  }
}
