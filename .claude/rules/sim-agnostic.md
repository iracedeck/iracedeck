# Sim-agnostic by default

iRaceDeck is meant to run on more than one simulator. Build everything new so that a second sim could use it unchanged. The test: would another sim's translator have to copy this code? Then it is in the wrong place.

1. **Logic, and what it remembers, goes in a sim-neutral package** (`SIM_NEUTRAL_PACKAGES` in `eslint.config.js`), such as `track-data`: calculations, estimates, thresholds, learned data and stores.
2. **An iRacing package only translates.** It reads telemetry, turns it into neutral input and passes it on, or sends the command. It decides nothing another sim would decide the same way.
3. **What packages share speaks racing, not iRacing.** An event payload, a setting or a stored file never carries an iRacing variable name, enum or bit field, and a stored file names its sim.
4. **Exceptions are named.** Something only iRacing has (black boxes, pit macros, chat), or a read #714 has not reached yet, stays in an iRacing package or an action, and the spec's *Sim boundary* section says what and why.
5. **Interpret a value once.** The sim's package works out a fact about the car, the race or the replay, and buttons and callouts read the result from the neutral state (#714). If the field you need is missing, add that one field, with its unit, its meaning and "not available". Never copy a sim's telemetry list.
6. **Existing code moves one group at a time**, in #714's order or when it is being changed anyway. The per-car data behind radar and spotter waits for a second sim.
