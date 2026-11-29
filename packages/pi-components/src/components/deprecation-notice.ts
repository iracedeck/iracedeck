/// <reference lib="dom" />
/**
 * The deprecation banner (issue #1813): `ird-deprecation-notice`.
 *
 * Auto-injected by `head-common.ejs` directly after the `ird-warnings` strip,
 * so every action Property Inspector gets it with no per-template markup, now
 * and for every future action. It names what replaces this action, or the
 * Mode it is set to, and the steps to swap the key; on a PI no rule matches it
 * renders nothing.
 *
 * WHAT IT READS, and when:
 *
 * - **Which action**: `actionInfo.action`, the UUID from the PI's registration
 *   (`getConnectionInfo()` in `sdpi-client.ts`). All three hosts supply it:
 *   Elgato and the Mirabox host natively, the Ulanzi bridge in the connection
 *   info it synthesises. It is what tells Camera Controls from Camera Cycle
 *   (Legacy), which share one PI page.
 * - **Which surface**: the registration's controller, through the same
 *   `classifyController` rule `window.irdResolveController` uses.
 * - **Which settings**: every path the action's rules name, their `also`
 *   conditions' paths included, each read through sdpi's `useSettings`
 *   GETTER. The setter is never touched, so the banner never saves. The getters read the shared settings object every sdpi
 *   control writes, so the component re-reads them on the shared page poller
 *   (`window.irdPoll`, the cadence the PI templates watch their selects at,
 *   #903), which is what follows a Mode changed in this PI, and on every
 *   `didReceiveSettings` (sdpi calls a `useSettings` callback only for those,
 *   never for the PI's own saves). It reads nothing in response to a DOM
 *   event: `ird-enable-feature` shipped a re-read on `change` once and broke
 *   every control on its page (`stream-deck-actions.md`).
 *
 * Matching is `@iracedeck/app-constants`' `matchDeprecations` over the raw
 * stored settings, the same function the plugin's key badge runs, so the two
 * cannot disagree. The banner names the first match, the most specific one.
 *
 * It ignores `showDeprecationBadges`: a user who hid the badges still learns
 * what replaces a key the moment they open its PI. It renders nothing on the
 * settings window, which has no action.
 *
 * Every string it writes goes through `textContent`.
 */
import { type Deprecation, DEPRECATIONS, matchDeprecations } from "@iracedeck/app-constants";

import { classifyController, getConnectionInfo } from "./sdpi-client.js";
import { inSettingsWindow } from "./settings-window-context.js";

/** The surface a rule is matched on. */
export type DeprecationSurface = "key" | "dial";

/** One run of the banner's text: plain, or bold. */
export interface NoticePart {
  readonly text: string;
  readonly strong: boolean;
}

/** A getter `useSettings` hands back: the value stored at its path, read from sdpi's shared settings object. */
type SettingsGetter = () => Promise<unknown>;

/**
 * The deprecated action's own name is not something any host's registration
 * carries (Elgato's and the Mirabox host's `actionInfo` hold the UUID, context,
 * device and settings; the Ulanzi bridge synthesises the same shape), and no
 * PI page has a title. So a whole-action rule opens with this, rather than a
 * name kept beside the registry that could drift from the manifests.
 */
export const WHOLE_ACTION_HEADING = "This action is being replaced.";

/**
 * Every path the rules read, each once, in rule order: a rule's own paths,
 * then its `also` conditions' (a Camera Controls key's `direction`), so a
 * condition changed in this PI raises or clears the banner like the Mode does.
 */
export function settingPaths(rules: readonly Deprecation[]): string[] {
  const paths: string[] = [];

  for (const rule of rules) {
    const setting = rule.setting;

    if (setting === undefined) continue;

    for (const path of [...setting.paths, ...(setting.also ?? []).map((condition) => condition.path)]) {
      if (!paths.includes(path)) paths.push(path);
    }
  }

  return paths;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The settings object the getters' values describe, each written at its
 * dotted path. A value of `undefined` is left out, so the path reads as
 * nothing stored (the rule's `unsetValue`), as it would in the raw object. A
 * path whose parent already holds a non-object is left out too, rather than
 * overwriting what another path read.
 */
export function buildSettings(values: ReadonlyArray<readonly [string, unknown]>): Record<string, unknown> {
  const settings: Record<string, unknown> = {};

  for (const [path, value] of values) {
    if (value === undefined) continue;

    const segments = path.split(".");
    const leaf = segments.pop();

    if (leaf === undefined) continue;

    let target: Record<string, unknown> | undefined = settings;

    for (const segment of segments) {
      const next: unknown = Object.prototype.hasOwnProperty.call(target, segment) ? target[segment] : undefined;

      if (next === undefined) {
        const created: Record<string, unknown> = {};

        target[segment] = created;
        target = created;
      } else if (isRecord(next)) {
        target = next;
      } else {
        target = undefined;
        break;
      }
    }

    if (target !== undefined && !Object.prototype.hasOwnProperty.call(target, leaf)) target[leaf] = value;
  }

  return settings;
}

/** The dial gesture slots' Property Inspector labels, as a banner names them. */
const GESTURE_SLOT_LABELS = "Press Action, Long Press, Tap Display or Long Touch";

/**
 * The banner's text for one rule, as runs of plain and bold text.
 *
 * - A Mode rule (one with a `setting`): "**This Mode is being replaced.** It
 *   still works, but will be removed in a future release. Use **Replay
 *   Control** with Mode **Next Lap** instead: add a Replay Control key in
 *   place of this one, set its Mode to Next Lap, then remove this key."
 * - A whole-action rule opens with {@link WHOLE_ACTION_HEADING} instead.
 * - A replacement with no choice to make: "Use **Camera Controls** instead:
 *   add a Camera Controls key in place of this one, set it up the same way,
 *   then remove this key."
 *
 * On a dial the steps say "dial" where they say "key". A rule whose
 * replacement choice is a Gesture opens "This Gesture is being replaced.",
 * since the stored value it matched is a gesture slot, not the Mode, and
 * names the slots, since the replacement PI has no control called "Gesture".
 * It never tells the user to remove the dial, whose Mode may be one that stays
 * (Cycle Camera and its siblings): "Use **Replay Control** with the gesture
 * **Jump to My Car** instead: set it on the same gesture slot (Press Action,
 * Long Press, Tap Display or Long Touch) of a Replay Control dial, then set
 * this slot to None. Keep this dial if you use its Mode."
 */
export function noticeParts(rule: Deprecation, surface: DeprecationSurface): NoticePart[] {
  const { actionName, choice } = rule.replacement;
  const control = surface === "dial" ? "dial" : "key";
  const heading =
    rule.setting === undefined ? WHOLE_ACTION_HEADING : `This ${choice?.field ?? "Mode"} is being replaced.`;
  const parts: NoticePart[] = [
    { text: heading, strong: true },
    { text: " It still works, but will be removed in a future release. Use ", strong: false },
    { text: actionName, strong: true },
  ];

  if (choice?.field === "Gesture") {
    // The replacement PI has no control labelled "Gesture": the gesture goes in
    // the same slot it held (Press Action, Long Press, Tap Display or Long Touch).
    // The dial itself stays when its Mode does (Cycle Camera and its siblings),
    // so the steps clear the old slot rather than remove the dial.
    parts.push(
      { text: " with the gesture ", strong: false },
      { text: choice.label, strong: true },
      {
        text: ` instead: set it on the same gesture slot (${GESTURE_SLOT_LABELS}) of a ${actionName} dial, then set this slot to None. Keep this dial if you use its Mode.`,
        strong: false,
      },
    );
  } else if (choice) {
    parts.push(
      { text: ` with ${choice.field} `, strong: false },
      { text: choice.label, strong: true },
      {
        text: ` instead: add a ${actionName} ${control} in place of this one, set its ${choice.field} to ${choice.label}, then remove this ${control}.`,
        strong: false,
      },
    );
  } else {
    parts.push({
      text: ` instead: add a ${actionName} ${control} in place of this one, set it up the same way, then remove this ${control}.`,
      strong: false,
    });
  }

  return parts;
}

let styleInjected = false;

export class DeprecationNotice extends HTMLElement {
  private container: HTMLDivElement | null = null;
  private _initialized = false;
  /** The action's rules, once the registration named a UUID that has any. */
  private rules: readonly Deprecation[] = [];
  private surface: DeprecationSurface = "key";
  /** One getter per path the rules read; `null` when sdpi-components is absent (no settings to read). */
  private getters: ReadonlyArray<readonly [string, SettingsGetter]> | null = null;
  /** Bumped by every read, so a read that resolves after a newer one never renders. */
  private readSeq = 0;
  /** The id of the rule on screen, or `null`, so a tick that changes nothing touches no DOM. */
  private shownId: string | null = null;
  private unpoll: (() => void) | undefined;

  connectedCallback(): void {
    if (this._initialized) {
      // Re-attached after a removal: resume the poll a disconnect stopped.
      if (this.getters !== null && this.getters.length > 0) this.startPolling();

      return;
    }

    this._initialized = true;
    this.injectStyle();
    this.container = document.createElement("div");
    this.appendChild(this.container);
    void this.start();
  }

  disconnectedCallback(): void {
    this.unpoll?.();
    this.unpoll = undefined;
  }

  private injectStyle(): void {
    if (styleInjected || typeof document === "undefined") return;

    // The `ird-warnings` info level's colours (warnings.ts), so the two banners
    // read as one family; no icon, since the text carries the message.
    const style = document.createElement("style");
    style.textContent = `
      ird-deprecation-notice { display: block; }
      ird-deprecation-notice .ird-deprecation-notice {
        margin: 8px 0;
        padding: 8px 10px;
        border-radius: 4px;
        background: #1e3a4a;
        border: 1px solid #2a6f97;
        color: #d6ecff;
        font-family: "Segoe UI", Arial, Roboto, Helvetica, sans-serif,
                     "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol";
        font-size: 9pt;
        line-height: 1.35;
      }
      ird-deprecation-notice .ird-deprecation-notice strong { font-weight: 600; color: #ffffff; }
    `;
    document.head.appendChild(style);
    styleInjected = true;
  }

  private async start(): Promise<void> {
    if (inSettingsWindow()) return;

    const info = await getConnectionInfo();
    const uuid = info?.actionInfo?.action;

    if (typeof uuid !== "string") return;

    const rules = DEPRECATIONS.filter((rule) => rule.actionUuids.includes(uuid));

    if (rules.length === 0) return;

    this.rules = rules;
    this.surface = classifyController(info?.actionInfo?.payload?.controller) === "Encoder" ? "dial" : "key";

    const sdpi = window.SDPIComponents;

    if (sdpi) {
      // The getter only: the setter `useSettings` also returns is never kept,
      // and the callback re-reads, nothing more, on every didReceiveSettings.
      this.getters = settingPaths(rules).map(
        (path) => [path, sdpi.useSettings(path, () => void this.refresh())[0] as SettingsGetter] as const,
      );
    }

    await this.refresh();

    if (this.getters !== null && this.getters.length > 0 && this.isConnected) this.startPolling();
  }

  private startPolling(): void {
    if (this.unpoll || !window.irdPoll) return;

    this.unpoll = window.irdPoll(() => void this.refresh());
  }

  /**
   * Read every path through its getter and show the first matching rule. With
   * no sdpi-components there are no settings: only a whole-action rule can
   * match then, which is what `matchDeprecations` does with `undefined`.
   */
  private async refresh(): Promise<void> {
    const seq = ++this.readSeq;
    let settings: unknown;

    if (this.getters !== null) {
      try {
        settings = buildSettings(
          await Promise.all(this.getters.map(async ([path, get]) => [path, await get()] as const)),
        );
      } catch {
        settings = undefined;
      }
    }

    if (seq !== this.readSeq) return;

    this.show(matchDeprecations(this.rules, this.surface, settings)[0]);
  }

  private show(rule: Deprecation | undefined): void {
    const id = rule?.id ?? null;

    if (!this.container || id === this.shownId) return;

    this.shownId = id;
    this.container.replaceChildren();

    if (rule === undefined) return;

    const banner = document.createElement("div");
    banner.className = "ird-deprecation-notice";
    banner.setAttribute("role", "note");

    for (const part of noticeParts(rule, this.surface)) {
      const run = document.createElement(part.strong ? "strong" : "span");
      run.textContent = part.text;
      banner.appendChild(run);
    }

    this.container.appendChild(banner);
  }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get("ird-deprecation-notice")) {
    customElements.define("ird-deprecation-notice", DeprecationNotice);
  }
}
