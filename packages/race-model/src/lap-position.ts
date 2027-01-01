/**
 * Where a lap-distance reading sits on the lap, in [0, 1), for distances round
 * the lap.
 *
 * A sim reads a car at the start/finish line a hair under 0 or a hair past 1,
 * and one still in the pits before a session well under 0. Such a reading is
 * the same place one lap on or back: -0.00004 is just short of the line, at
 * 0.99996, and 1.00001 just past it. The circular distances assume both ends in
 * [0, 1): `(x - y + 1) % 1` goes negative otherwise.
 *
 * Not for adding laps and fraction, which takes the reading as it stands.
 *
 * @param reading - a finite lap fraction the sim's own reader accepted
 */
export function lapPosition(reading: number): number {
  const position = reading - Math.floor(reading);

  // A hair under 0 can round to 1, which is the line itself.
  return position < 1 ? position : 0;
}

/**
 * How far round the lap it is from one lap-distance reading forward to
 * another, across the line when that lies between, in [0, 1).
 */
export function forwardLaps(from: number, to: number): number {
  return lapPosition(lapPosition(to) - lapPosition(from));
}
