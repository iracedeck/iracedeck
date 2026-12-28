/** The pit-zone section of one track's file, as the store keeps it (issue #2067). */
import type { SectionMerge, SectionSlot } from "@iracedeck/shared-file-store";
import {
  applyPitZoneTrackLength,
  createPitZoneSection,
  dropPitZoneClipsAhead,
  foldPitZoneClip,
  foldPitZoneClips,
  isDuplicatePitZoneClip,
  type PitLaneTrackIdentity,
  type PitZoneClip,
  type PitZoneSection,
} from "@iracedeck/track-data";

export class PitZoneSlot implements SectionSlot<PitLaneTrackIdentity, PitZoneSection> {
  dirty = false;
  /** The file's section at the session's track length plus this process's clips. */
  private section: PitZoneSection;
  /**
   * This process's own clips, all of the session's track length, as long as
   * {@link section} keeps them: it alone sees a pair whose other car is the file's.
   */
  private own: PitZoneClip[] = [];

  constructor(
    private identity: PitLaneTrackIdentity,
    private readonly now: () => Date,
  ) {
    this.section = createPitZoneSection(identity.trackLength);
  }

  /** A copy of the section in memory, or `null` when it holds no clip. */
  read(): PitZoneSection | null {
    return this.section.clips.length > 0 ? structuredClone(this.section) : null;
  }

  /** Fold one clip in and remember it as this process's own; why not, when it is refused. */
  record(clip: PitZoneClip): string | null {
    const now = this.now().getTime();
    const result = foldPitZoneClip(dropPitZoneClipsAhead(this.section, now), clip);

    if (!result.accepted) return result.reason;

    this.section = result.section;

    this.own = [...this.own, clip].filter((own) =>
      result.section.clips.some((kept) => isDuplicatePitZoneClip(kept, own)),
    );

    return null;
  }

  /** Own clips of another track length are dropped: the pit entry may have moved. */
  setIdentity(track: PitLaneTrackIdentity): void {
    if (track.trackLength !== this.identity.trackLength) {
      // An unsaved one goes with them. Left dirty, the slot would empty the
      // stored section on the next save, with no clip of its own.
      this.dirty = false;
      this.own = [];
    }

    this.identity = track;
  }

  rebase(stored: PitZoneSection | undefined): void {
    this.section = this.mergeOwn(stored).section;
  }

  /**
   * Never empties a section of another length without a new clip of its own:
   * two processes on two builds of one track would otherwise empty each other's.
   */
  merge(stored: PitZoneSection | undefined): SectionMerge<PitZoneSection> {
    const { trackLength } = this.identity;

    if (!this.dirty && stored !== undefined && stored.trackLength !== trackLength) {
      // With no clip of its own there is nothing to hold back.
      if (this.own.length === 0) return { section: stored, missing: 0 };

      return {
        held: {
          key: `zone-length:${stored.trackLength}`,
          message: (file) =>
            `Track data file ${file} holds track length "${stored.trackLength}" while this session has "${trackLength}"; another process may be on another build of the track, so its pit-zone clips are only written when one is seen`,
        },
      };
    }

    const { section, missing } = this.mergeOwn(stored);

    return missing === 0 ? { section: stored, missing } : { section, missing };
  }

  /** `stored` brought to the session's track length and rid of clips a wrong clock dated ahead, with this process's own clips folded in. */
  private mergeOwn(stored: PitZoneSection | undefined): { section: PitZoneSection; missing: number } {
    const now = this.now().getTime();
    const base = dropPitZoneClipsAhead(applyPitZoneTrackLength(stored, this.identity.trackLength), now);
    // Its own too: folded back into the base that just lost them, they would be missing on every merge.
    const own = dropPitZoneClipsAhead({ ...base, clips: this.own }, now).clips;
    const { section, added } = foldPitZoneClips(base, own);

    return { section, missing: added.length };
  }
}
