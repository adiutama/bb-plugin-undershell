/** An error's message, for showing to the user. */
export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
