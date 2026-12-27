/**
 * The one platform committed and published voice packs are made on (#2088).
 *
 * A pack's sha-256 is a contract: the release makes every pack again and
 * refuses one whose bytes differ from the committed catalog entry. But
 * `ffmpeg-static` installs a different ffmpeg build per platform (5.3.0: 7.0.2
 * on Linux x64, 6.1 on Windows), so the same clips never give the same bytes
 * on two of them. The release job runs on this platform, so an entry written
 * anywhere else could not pass it.
 */
export const PACK_PLATFORM = Object.freeze({ platform: "linux", arch: "x64" });

/** `PACK_PLATFORM` as the pack record spells it. */
export const PACK_PLATFORM_NAME = `${PACK_PLATFORM.platform}-${PACK_PLATFORM.arch}`;

/**
 * Why a committed pack cannot be made on `host`, or `null` when it can.
 *
 * @param {{ platform: string; arch: string }} [host] — defaults to this process; a test's seam
 * @returns {string | null}
 */
export function packPlatformProblem(host = process) {
  if (host.platform === PACK_PLATFORM.platform && host.arch === PACK_PLATFORM.arch) return null;

  return (
    `Voice packs are made on ${PACK_PLATFORM.platform} ${PACK_PLATFORM.arch} only, and this is ${host.platform} ` +
    `${host.arch}: ffmpeg differs between platforms, so the release could not make the same bytes again. Run it in a ` +
    "cloud thread or in WSL."
  );
}
