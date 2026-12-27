# Sim-agnostic by default

iRaceDeck is meant to run on more than one simulator. Build everything new so that a second sim could use it unchanged. The test: would another sim's translator have to copy this code? Then it is in the wrong place.

1. **Logic, and what it remembers, goes in a sim-neutral package** (`SIM_NEUTRAL_PACKAGES` in `eslint.config.js`), such as `track-data`: calculations, estimates, thresholds, learned data and stores.
2. **An iRacing package only translates.** It reads telemetry, turns it into neutral input and passes it on, or sends the command. It decides nothing another sim would decide the same way.
3. **What packages share speaks racing, not iRacing.** An event payload, a setting or a stored file never carries an iRacing variable name, enum or bit field, and a stored file names its sim.
4. **Exceptions are named.** Something only iRacing has (black boxes, pit macros, chat), or a read with no neutral path yet, stays in an iRacing package or an action, and the spec's *Sim boundary* section says what and why.
5. **New code only.** Existing code moves when it is being changed anyway. Never build a general model of a sim ahead of the second one (#714).
