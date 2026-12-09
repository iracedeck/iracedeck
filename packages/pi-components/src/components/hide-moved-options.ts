/**
 * Options a select keeps only for the keys already set to them (issue #1806).
 *
 * When a mode moves to another action, keys already set to it keep working,
 * so its value stays in the action's schema and its `<option>` stays in the
 * template, marked `data-moved-to="<action>"`. A new key must not be offered
 * it, but a key that stores it must still show it: the vendored `sdpi-select`
 * draws its `default` when the stored value has no option, so a key whose
 * option was simply dropped would read as the default mode, and picking that
 * would save nothing.
 *
 * The value compared is the one the component draws (issue #1864, decision 7):
 * the stored value with an alias mapped to its option, and the `default`
 * attribute both for nothing stored and for a value that matches no option of
 * the select, counting the moved options while they are out of the DOM. So a
 * dial storing a Mode from a newer build, whose PI sets the `default` to the
 * Mode the plugin reports, keeps that Mode's moved option when it is the one
 * reported.
 *
 * Three facts of the vendored `sdpi-select` (`browser/sdpi-components.js`,
 * v4.0.1) decide the shape:
 *
 * - It offers every light-DOM `<option>`, `hidden` or not, so hiding takes
 *   removing the node.
 * - It reads its options through a `childList` observer on the element alone,
 *   and lists its direct children in the order the observer saw them ADDED,
 *   not in document order; the options of an `<optgroup>` it reads in document
 *   order, but a change inside one reaches no observer. So a restored option
 *   is put back next to a placeholder comment left in its place, and then the
 *   element's children are re-inserted as they stand: one batch the observer
 *   reads as the document order, which also makes it re-read an optgroup.
 * - Its stored value comes from `SDPIComponents.useSettings`, whose getter
 *   resolves once the first settings have arrived and reads the value sdpi
 *   holds, a user's own pick included; a dotted key (`dial.mode`) reads the
 *   nested value. That is the one source read here, so nothing is decided
 *   before the settings are known.
 *
 * Until the first settings arrive the select is disabled, so no moved option
 * can be picked before the stored value is known; a failed first read re-enables
 * it with every option offered.
 *
 * The helper never saves: it calls only the hook's getter, and moving option
 * nodes changes no `value`, which is the only thing the component saves on.
 * It re-decides on every settings push, on the select's `input`, `change` and
 * `valuechange` (the component's own event when its value changes), and when
 * its `default` attribute changes, since a script may resolve that late.
 *
 * Inline PI scripts call `window.irdHideMovedOptions(select, { aliases })`.
 */
import type { SettingsHook } from "./key-binding-utils.js";

/**
 * How long the select stays locked waiting for the first settings read before
 * it is given back with every option offered (#1840): the same wait the PI's
 * settings router gives its bootstrap read (`BOOTSTRAP_TIMEOUT_MS` in
 * `settings-channel/router.ts`, which this bundle cannot import).
 */
export const FIRST_SETTINGS_WAIT_MS = 3000;

/** The attribute that marks an option as moved to another action. */
export const MOVED_ATTRIBUTE = "data-moved-to";

export interface HideMovedOptionsOptions {
  /**
   * Stored values that mean a marked option's value, `{ stored: option }`:
   * a legacy spelling the plugin rewrites on appear keeps its option offered
   * until the rewrite arrives.
   */
  aliases?: Record<string, string>;
}

/** The part of `window.SDPIComponents` the helper reads. */
export interface SettingsSource {
  useSettings: (key: string, callback: (value: string) => void, debounceMs?: number | null) => SettingsHook;
}

/** One marked option and the comment that holds its place while it is out. */
interface MovedOption {
  option: HTMLOptionElement;
  placeholder: Comment;
}

/** The selects already handled: a second call on one is a no-op. */
const installed = new WeakSet<HTMLElement>();

/** Whether a stored value is no value: the component then shows its `default`. */
function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/**
 * The value the select shows for `stored`, as the vendored `sdpi-select` draws
 * it: an alias mapped to its option, and the `default` attribute at this moment
 * for nothing stored or, when `optionValues` is given, for a value (after
 * aliases) that matches none of them.
 */
export function effectiveValue(
  stored: unknown,
  defaultValue: string | null,
  aliases: Record<string, string> = {},
  optionValues?: ReadonlySet<string>,
): string | null {
  if (isUnset(stored)) return defaultValue;

  const raw = String(stored);
  const value = Object.prototype.hasOwnProperty.call(aliases, raw) ? aliases[raw] : raw;

  return optionValues === undefined || optionValues.has(value) ? value : defaultValue;
}

/**
 * Remove the select's options marked `data-moved-to` unless one is the value
 * it stores, once the settings are known, and keep deciding as they change.
 */
export function hideMovedOptions(
  select: HTMLElement,
  options: HideMovedOptionsOptions = {},
  sdpi: SettingsSource | null | undefined = window.SDPIComponents,
): void {
  if (installed.has(select)) return;

  const key = select.getAttribute("setting");

  // No setting to read, or no settings at all: nothing is known, so every
  // option stays offered rather than hiding one a key may store.
  if (!key || !sdpi) return;

  installed.add(select);

  const aliases = options.aliases ?? {};
  const moved: MovedOption[] = Array.from(select.querySelectorAll<HTMLOptionElement>(`option[${MOVED_ATTRIBUTE}]`)).map(
    (option) => {
      const placeholder = select.ownerDocument.createComment(` ${option.value}: ${MOVED_ATTRIBUTE} `);

      // A comment is not an option: the component's observer ignores it.
      option.before(placeholder);

      return { option, placeholder };
    },
  );

  if (moved.length === 0) return;

  let known = false;
  let scheduled = false;

  const [read] = sdpi.useSettings(key, () => {
    known = true;
    schedule();
  });

  /** Every option value of the select: those in the DOM, and the moved ones while they are out. */
  function optionValues(): Set<string> {
    const values = new Set(Array.from(select.querySelectorAll("option"), (option) => option.value));

    for (const { option } of moved) values.add(option.value);

    return values;
  }

  function apply(stored: unknown): void {
    const shown = effectiveValue(stored, select.getAttribute("default"), aliases, optionValues());
    let restored = false;
    let changed = false;

    for (const { option, placeholder } of moved) {
      const keep = option.value === shown;
      const present = option.parentNode !== null;

      if (keep === present) continue;

      changed = true;

      if (keep) {
        placeholder.after(option);
        restored = true;
      } else {
        option.remove();
      }
    }

    // A restored option reached the observer as an ADD, which it lists last,
    // and one inside an optgroup reached no observer at all: re-insert the
    // children as they stand, which the observer reads in document order.
    // A removal at the top level needs nothing more, but one in an optgroup
    // does, so any change takes the same path.
    if (restored || (changed && moved.some(({ placeholder }) => placeholder.parentNode !== select))) {
      select.replaceChildren(...Array.from(select.childNodes));
    }
  }

  // One decision per turn, after whatever triggered it has settled: a user's
  // pick is stored by the component only after its `change` and a render.
  function schedule(): void {
    if (scheduled) return;

    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      void read().then((stored) => {
        known = true;
        apply(stored);
      });
    }, 0);
  }

  for (const type of ["input", "change", "valuechange"]) {
    select.addEventListener(type, () => {
      if (known) schedule();
    });
  }

  new MutationObserver(() => {
    if (known) schedule();
  }).observe(select, { attributes: true, attributeFilter: ["default"] });

  // Until the first settings arrive every option is offered, so a moved one
  // could be picked and saved on a brand-new key: block the pick by disabling
  // the select (the component disables its inner `<select>` with it), and give
  // it back as it was once the first read settles. A failed read leaves every
  // option offered, as with no settings at all, and the control usable.
  const wasDisabled = select.hasAttribute("disabled");

  if (!wasDisabled) select.setAttribute("disabled", "");

  let locked = true;

  function unlock(): void {
    if (!locked) return;

    locked = false;
    clearTimeout(lockTimer);

    if (!wasDisabled) select.removeAttribute("disabled");
  }

  // A read that never settles (a host that never sends the settings) must not
  // leave the select dead: after the PI's bootstrap wait the lock goes,
  // every option still offered, and a late read still decides as it arrives.
  const lockTimer = setTimeout(unlock, FIRST_SETTINGS_WAIT_MS);

  // The getter resolves once the first settings have arrived. Whatever the
  // first decision does, the select is given back: a read that fails, or a
  // decision that throws, is logged and leaves the control usable.
  void read()
    .then((stored) => {
      known = true;
      apply(stored);
    })
    .catch((error: unknown) => {
      console.error("irdHideMovedOptions: the first decision failed", error);
    })
    .finally(unlock);
}

/** The window surface `installHideMovedOptions` needs; injectable for testing. */
type InstallTarget = { irdHideMovedOptions?: (select: HTMLElement, options?: HideMovedOptionsOptions) => void };

declare global {
  interface Window {
    /** Remove a select's options marked `data-moved-to` unless one is its stored value (issue #1806). */
    irdHideMovedOptions?: (select: HTMLElement, options?: HideMovedOptionsOptions) => void;
  }
}

/** Expose the helper as `window.irdHideMovedOptions`. Idempotent. */
export function installHideMovedOptions(win: InstallTarget = window): void {
  if (win.irdHideMovedOptions) return;

  win.irdHideMovedOptions = (select, options) => hideMovedOptions(select, options);
}
