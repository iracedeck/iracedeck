/** The pit-zone section of one track's file, as the store keeps it (issue #2067). */
import type { SectionMerge, SectionSlot } from "@iracedeck/shared-file-store";
import {
  applyPitZoneTrackLength,
  createPitZoneSection,
  dropPitZoneClipsAhead,
  foldPitZoneClip,
  type PitLaneTrackIdentity,
  type PitZoneClip,
  type PitZoneSection,
} from "@iracedeck/track-data";

export class PitZoneSlot implements SectionSlot<PitLaneTrackIdentity, PitZoneSection> {
  dirty = false;
  /** The file's section at the session's track length plus this process's clips. */
  private section: PitZoneSection;
  /**
   * This process's own clips, all of the session's track length. Kept as a
   * section, since one its fold evicts could not re-enter the file's either.
   */
  private own: PitZoneSection;

  constructor(
    private identity: PitLaneTrackIdentity,
    private readonly now: () => Date,
  ) {
    this.section = createPitZoneSection(identity.trackLength);
    this.own = createPitZoneSection(identity.trackLength);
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

    const own = foldPitZoneClip(dropPitZoneClipsAhead(this.own, now), clip);

    if (own.accepted) this.own = own.section;

    return null;
  }

  /** Own clips of another track length are dropped: the pit entry may have moved. */
  setIdentity(track: PitLaneTrackIdentity): void {
    if (track.trackLength !== this.identity.trackLength) {
      // An unsaved one goes with them. Left dirty, the slot would empty the
      // stored section on the next save, with no clip of its own.
      this.dirty = false;
      this.own = createPitZoneSection(track.trackLength);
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
      if (this.own.clips.length === 0) return { section: stored, missing: 0 };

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
    let section = dropPitZoneClipsAhead(
      applyPitZoneTrackLength(stored, this.identity.trackLength),
      this.now().getTime(),
    );
    let missing = 0;

    for (const clip of this.own.clips) {
      const result = foldPitZoneClip(section, clip);

      if (result.accepted) {
        section = result.section;
        missing++;
      }
    }

    return { section, missing };
  }
}
