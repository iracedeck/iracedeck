/** The pit-lane section of one track's file, as the store keeps it (issue #1112). */
import type { SectionHold, SectionMerge, SectionSlot } from "@iracedeck/shared-file-store";
import {
  applyTrackLength,
  foldSample,
  PIT_LANE_LANDMARK_NAMES,
  PIT_LANE_WINDOW_CAP,
  type PitLaneLandmarkName,
  type PitLaneLandmarks,
  type PitLaneLandmarkSample,
  type PitLaneSection,
  type PitLaneTrackIdentity,
} from "@iracedeck/track-data";

/**
 * This process's own samples kept per landmark for the re-fold on write.
 * Twice the window: a sample older than a full window is stale and could not
 * re-enter it anyway, and the margin covers another process's samples
 * interleaving with ours.
 */
export const TRACK_STORE_OWN_SAMPLES_CAP = 2 * PIT_LANE_WINDOW_CAP;

/** One of this process's own samples, with the track length it was learned under. */
interface OwnSample {
  sample: PitLaneLandmarkSample;
  trackLength: string;
}

function hasLandmarks(section: PitLaneSection): boolean {
  return PIT_LANE_LANDMARK_NAMES.some((name) => section.landmarks[name] !== undefined);
}

export class PitLaneSlot implements SectionSlot<PitLaneTrackIdentity, PitLaneSection> {
  dirty = false;
  /** The file's section at the session's track length plus this process's samples. */
  private section: PitLaneSection;
  /** This process's own recent samples per landmark, oldest first. */
  private readonly own = new Map<PitLaneLandmarkName, OwnSample[]>();

  constructor(
    private identity: PitLaneTrackIdentity,
    private readonly now: () => Date,
  ) {
    this.section = applyTrackLength(undefined, identity.trackLength, identity.trackLengthM);
  }

  /** A copy of the section in memory, or `null` when it holds no landmark. */
  read(): PitLaneSection | null {
    return hasLandmarks(this.section) ? structuredClone(this.section) : null;
  }

  /** Fold one sample in and remember it as this process's own; why not, when it is refused. */
  record(landmark: PitLaneLandmarkName, sample: PitLaneLandmarkSample, trackLengthM: number | null): string | null {
    const result = foldSample(this.section.landmarks[landmark], sample, this.now().toISOString(), trackLengthM);

    if (!result.accepted) return result.reason;

    this.section = { ...this.section, landmarks: { ...this.section.landmarks, [landmark]: result.record } };

    const samples = this.own.get(landmark) ?? [];

    samples.push({ sample: { ...sample }, trackLength: this.identity.trackLength });
    samples.sort((a, b) => a.sample.at - b.sample.at);

    if (samples.length > TRACK_STORE_OWN_SAMPLES_CAP) samples.splice(0, samples.length - TRACK_STORE_OWN_SAMPLES_CAP);

    this.own.set(landmark, samples);

    return null;
  }

  /** Own samples of another track length are dropped: they belong to the old geometry. */
  setIdentity(track: PitLaneTrackIdentity): void {
    // An unsaved one goes with them. Left dirty, the slot would rebuild the
    // stored landmarks on the next fuel lap's save, with no sample of its own.
    if (track.trackLength !== this.identity.trackLength) this.dirty = false;

    this.identity = track;

    for (const [name, samples] of this.own) {
      this.own.set(
        name,
        samples.filter((own) => own.trackLength === track.trackLength),
      );
    }
  }

  rebase(stored: PitLaneSection | undefined): void {
    this.section = this.mergeOwn(stored).section;
  }

  /**
   * Never rebuilds without a new sample of its own: two processes on two
   * builds of one track would otherwise rebuild the file back and forth, each
   * discarding the other's windows. A save of a sample still rebuilds, so the
   * section follows whichever process last learned one.
   */
  merge(stored: PitLaneSection | undefined): SectionMerge<PitLaneSection> {
    if (!this.dirty && stored !== undefined && stored.trackLength !== this.identity.trackLength) {
      const rewritten = [...this.own.values()].some((samples) => samples.length > 0);

      // With no sample of its own there is nothing to hold back.
      return rewritten ? { held: this.heldFor(stored.trackLength) } : { section: stored, missing: 0 };
    }

    const { section, accepted } = this.mergeOwn(stored);

    if (!this.dirty && accepted === 0) return { section: stored, missing: 0 };

    return { section: { ...section, trackVersion: this.identity.trackVersion }, missing: accepted };
  }

  private heldFor(storedLength: string): SectionHold {
    const { trackLength } = this.identity;

    return {
      key: `length:${storedLength}`,
      message: (file) =>
        `Track data file ${file} holds track length "${storedLength}" while this session has "${trackLength}"; another process may be on another build of the track, so its landmarks are only written when one is learned`,
    };
  }

  /**
   * `stored` brought to the session's track length, with this process's own
   * samples of that length re-folded in (oldest first). `accepted` counts the
   * re-folds that changed something: zero when every own sample is already
   * there (or stale).
   */
  private mergeOwn(stored: PitLaneSection | undefined): { section: PitLaneSection; accepted: number } {
    const { trackLength, trackLengthM } = this.identity;
    const section = applyTrackLength(stored, trackLength, trackLengthM);
    const landmarks: PitLaneLandmarks = { ...section.landmarks };
    const at = this.now().toISOString();
    let accepted = 0;

    for (const [name, samples] of this.own) {
      for (const own of samples) {
        if (own.trackLength !== trackLength) continue;

        const result = foldSample(landmarks[name], own.sample, at, trackLengthM);

        if (result.accepted) {
          landmarks[name] = result.record;
          accepted++;
        }
      }
    }

    return { section: accepted === 0 ? section : { ...section, landmarks }, accepted };
  }
}
