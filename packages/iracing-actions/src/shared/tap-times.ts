/**
 * Asks for one turn's taps of a binding all at once (#1911). They still go out
 * one by one, in the keyboard's or the SimHub role's queue, but a press made
 * just after the turn queues behind the last of them; a loop that awaits each
 * tap lets it in between. Resolves when the last has finished.
 */
export async function tapTimes(taps: number, tap: () => Promise<unknown>): Promise<void> {
  await Promise.all(Array.from({ length: taps }, () => tap()));
}
