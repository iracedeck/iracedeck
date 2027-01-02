# @iracedeck/audio-feedback

The sounds the deck makes for itself, whatever the sim: they answer a press or a volume step, and belong to neither the Race Engineer nor the radar. Sim-neutral (`SIM_NEUTRAL_PACKAGES`): it sees the sim only through `deck-core`'s `SimConnection` and what the composition root injects.

- `press-sounds.ts` — `playPressSound`, the `play` delegate `plugin-runtime` hands `deck-core`'s `initPressSounds` (#269). It reads neither the mode nor the connection: the wrapper in `deck-core` owns those gates. `press-sound-previews.ts` holds the settings window's two Test buttons.
- `volume-tick.ts` — one tick per volume step (#1455): `playVolumeTick` for iRaceDeck's own levels, `tickSimVolumeStep` for the sim's, which ticks only while the sim is connected.
- `audio-levels.ts` — the three volume globals, read and clamped. Both modules above read it, so it imports neither: the plugin build refuses a cycle.
- `audio-session-hold.ts` — keeps the audio device open while the sim runs and the Race Engineer, the radar or press sounds are on (#1347). Everything is injected; started once, in `startServices`.

Press sounds and ticks play on `AudioChannel.Feedback`, which belongs to no bus, at Radar Volume with a floor. What steps a volume and applies it to a bus is `iracing-actions`' `audio-volume.ts`; the radar's and the engineer's own previews are its `audio-previews.ts`.
