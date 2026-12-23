/** A list of warnings. If a warning is the same as an earlier warning, the list does not add it again. /slop */
export class WarningList {
  readonly #messages = new Set<string>();

  add(message: string): void {
    this.#messages.add(message);
  }

  list(): string[] {
    return [...this.#messages];
  }
}
