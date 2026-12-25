// @vitest-environment jsdom
import { CAMERA_CATALOG_KEY, type CameraCatalogView } from "@iracedeck/app-constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Importing the module also registers the custom element.
import {
  CAMERA_CATALOG_REMOVE_ARM_MS,
  cameraCatalogRows,
  cameraGroupsToRemove,
  formatLastSeen,
} from "./camera-catalog-list.js";

type SettingsCallback = (value: string) => void;

const CATALOG: CameraCatalogView = {
  version: 1,
  tracks: [
    { id: 1, name: "Spa", config: "" },
    { id: 2, name: "Monza", config: "" },
    { id: 3, name: "Daytona", config: "" },
    { id: 4, name: "Sebring", config: "" },
    { id: 5, name: "Spa", config: "Endurance" },
  ],
  groups: [
    { name: "TV1", tracks: [0, 1, 2, 3, 4], lastSeen: "2026-11-08T12:00:00.000Z" },
    { name: "drone", tracks: [0], lastSeen: "2026-10-01T12:00:00.000Z" },
    { name: "CrankItUp", tracks: [], lastSeen: "2026-09-15T12:00:00.000Z" },
  ],
  // The card lists every track, the current one included.
  current: { trackId: 2, groups: ["TV1"] },
};

describe("cameraCatalogRows", () => {
  it("lists every remembered name alphabetically, with every track that has it", () => {
    expect(cameraCatalogRows(CATALOG)).toEqual([
      { name: "CrankItUp", tracks: [], lastSeen: "2026-09-15T12:00:00.000Z" },
      { name: "drone", tracks: ["Spa"], lastSeen: "2026-10-01T12:00:00.000Z" },
      { name: "TV1", tracks: ["Daytona", "Monza", "Sebring", "Spa"], lastSeen: "2026-11-08T12:00:00.000Z" },
    ]);
  });

  it("is empty with no catalog", () => {
    expect(cameraCatalogRows(null)).toEqual([]);
  });

  it("sorts by last seen, newest first, undated names last and ties by name (#1987)", () => {
    const group = (name: string, lastSeen: string) => ({ name, tracks: [], lastSeen });
    const catalog: CameraCatalogView = {
      ...CATALOG,
      groups: [
        group("undated-b", ""),
        group("old", "2026-01-01T00:00:00.000Z"),
        group("tie-b", "2026-06-01T00:00:00.000Z"),
        group("Undated-a", "yesterday"),
        group("Tie-a", "2026-06-01T00:00:00.000Z"),
        group("new", "2026-11-01T00:00:00.000Z"),
      ],
    };

    expect(cameraCatalogRows(catalog, "last-seen").map((row) => row.name)).toEqual([
      "new",
      "Tie-a",
      "tie-b",
      "old",
      "Undated-a",
      "undated-b",
    ]);
  });
});

describe("cameraGroupsToRemove (#1987)", () => {
  const now = new Date("2026-12-10T12:00:00.000Z");

  it("takes the names older than the age, never the session's, and all but the session's for null", () => {
    expect(cameraGroupsToRemove(CATALOG, 30, now)).toEqual(["drone", "CrankItUp"]);
    expect(cameraGroupsToRemove(CATALOG, 90, now)).toEqual([]);
    expect(cameraGroupsToRemove(CATALOG, null, now)).toEqual(["drone", "CrankItUp"]);
    expect(cameraGroupsToRemove({ ...CATALOG, current: null }, null, now)).toHaveLength(3);
  });

  it("is empty with no catalog", () => {
    expect(cameraGroupsToRemove(null, null, now)).toEqual([]);
  });
});

describe("formatLastSeen", () => {
  it("shows the date in the viewer's time zone", () => {
    const iso = "2026-11-08T12:00:00.000Z";
    const date = new Date(iso);
    const expected = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

    expect(formatLastSeen(iso)).toBe(expected);
  });

  it("is empty for a missing or unreadable time", () => {
    expect(formatLastSeen("")).toBe("");
    expect(formatLastSeen("yesterday")).toBe("");
  });
});

describe("ird-camera-catalog-list", () => {
  let el: HTMLElement;
  let callback: SettingsCallback | undefined;
  let send: ReturnType<typeof vi.fn>;
  /** The catalog sdpi already holds, which the hook's getter returns; undefined: none delivered yet. */
  let stored: string | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.replaceChildren();
    callback = undefined;
    stored = undefined;
    send = vi.fn(() => Promise.resolve());
    (window as unknown as Record<string, unknown>).SDPIComponents = {
      useGlobalSettings: (key: string, cb: SettingsCallback) => {
        if (key === CAMERA_CATALOG_KEY) callback = cb;

        // Before sdpi's first delivery the getter never resolves.
        return [() => (stored === undefined ? new Promise(() => {}) : Promise.resolve(stored)), vi.fn()];
      },
      streamDeckClient: { send },
    };
    el = document.createElement("ird-camera-catalog-list");
    document.body.appendChild(el);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const publish = (view: unknown): void => callback?.(typeof view === "string" ? view : JSON.stringify(view));
  const rows = (): HTMLElement[] => Array.from(el.querySelectorAll<HTMLElement>(".ird-cc-row"));
  const button = (name: string): HTMLButtonElement =>
    el.querySelector<HTMLButtonElement>(`.ird-cc-row[data-name="${name}"] button`) as HTMLButtonElement;

  it("shows the catalog sdpi already held when it connected (#1653 review)", async () => {
    // The push that brought it came before this element subscribed, and sdpi
    // does not replay one; only the hook's getter still has it.
    stored = JSON.stringify(CATALOG);
    document.body.replaceChildren();
    el = document.createElement("ird-camera-catalog-list");
    document.body.appendChild(el);
    await Promise.resolve();
    await Promise.resolve();

    expect(rows().map((r) => r.dataset.name)).toEqual(["CrankItUp", "drone", "TV1"]);
  });

  it("says nothing is remembered before the catalog arrives, and for a bad payload", () => {
    expect(el.querySelector(".ird-cc-empty")).not.toBeNull();

    publish("not json");

    expect(rows()).toHaveLength(0);
    expect(el.querySelector(".ird-cc-empty")).not.toBeNull();
  });

  it("renders one row per name with its tracks and when it was last seen", () => {
    publish(CATALOG);

    expect(rows().map((r) => r.dataset.name)).toEqual(["CrankItUp", "drone", "TV1"]);
    expect(el.querySelector(".ird-cc-count")?.textContent).toBe("3 remembered groups");

    const meta = rows().map((r) => r.querySelector(".ird-cc-meta")?.textContent ?? "");

    expect(meta[0]).toMatch(/^On no track's current camera file · last seen \d{4}-\d{2}-\d{2}$/);
    expect(meta[1]).toMatch(/^On Spa · last seen /);
    expect(meta[2]).toMatch(/^On Daytona, Monza, Sebring \+1 · last seen /);
    expect(rows()[2].querySelector(".ird-cc-meta")?.getAttribute("title")).toBe("Daytona, Monza, Sebring, Spa");
  });

  it("renders a name as text, never as markup", () => {
    publish({ ...CATALOG, groups: [{ name: "<img src=x onerror=alert(1)>", tracks: [], lastSeen: "" }] });

    expect(el.querySelector("img")).toBeNull();
    expect(rows()[0].querySelector(".ird-cc-name")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("lists and removes groups named like Object.prototype members", () => {
    publish({
      ...CATALOG,
      groups: ["__proto__", "constructor", "toString"].map((name) => ({ name, tracks: [0], lastSeen: "" })),
    });

    expect(rows().map((r) => r.dataset.name)).toEqual(["__proto__", "constructor", "toString"]);

    button("__proto__").click();
    button("__proto__").click();

    expect(send).toHaveBeenCalledWith("sendToPlugin", { event: "cameraCatalogRemove", name: "__proto__" });
  });

  it("sends nothing on the first Remove press, which only arms it", () => {
    publish(CATALOG);
    button("drone").click();

    expect(send).not.toHaveBeenCalled();
    expect(button("drone").textContent).toBe("Remove — are you sure?");
  });

  it("names the group in the button in both states, and the confirmation once armed (#1653 review)", () => {
    publish(CATALOG);

    expect(button("drone").getAttribute("aria-label")).toBe("Remove drone");

    button("drone").click();
    expect(button("drone").getAttribute("aria-label")).toBe("Remove drone — press again to confirm");

    // Across a push that rebuilds the row, and back once the arm lapses.
    publish({ ...CATALOG, current: null });
    expect(button("drone").getAttribute("aria-label")).toBe("Remove drone — press again to confirm");

    vi.advanceTimersByTime(CAMERA_CATALOG_REMOVE_ARM_MS);
    expect(button("drone").getAttribute("aria-label")).toBe("Remove drone");
  });

  it("sends cameraCatalogRemove with the name on the second press", () => {
    publish(CATALOG);
    button("drone").click();
    button("drone").click();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("sendToPlugin", { event: "cameraCatalogRemove", name: "drone" });
    expect(button("drone").textContent).toBe("Remove");
  });

  it("disarms after the arm window", () => {
    publish(CATALOG);
    button("drone").click();
    vi.advanceTimersByTime(CAMERA_CATALOG_REMOVE_ARM_MS);
    button("drone").click();

    expect(send).not.toHaveBeenCalled();
  });

  it("arming another row disarms the first", () => {
    publish(CATALOG);
    button("drone").click();
    button("TV1").click();

    expect(button("drone").textContent).toBe("Remove");
    button("drone").click();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps an arm across a push that still lists the name, and drops it when the name leaves", () => {
    publish(CATALOG);
    button("drone").click();
    publish({ ...CATALOG, current: null });

    expect(button("drone").textContent).toBe("Remove — are you sure?");

    publish({ ...CATALOG, groups: CATALOG.groups.filter((g) => g.name !== "drone") });
    publish(CATALOG);

    expect(button("drone").textContent).toBe("Remove");
  });

  describe("sorting and removing many (#1987)", () => {
    const bulk = (scope: "unseen" | "all"): HTMLButtonElement =>
      el.querySelector<HTMLButtonElement>(`button[data-scope="${scope}"]`) as HTMLButtonElement;
    const select = (index: number): HTMLSelectElement => el.querySelectorAll("select")[index];
    const choose = (index: number, value: string): void => {
      select(index).value = value;
      select(index).dispatchEvent(new Event("change", { bubbles: true }));
    };
    const toolbar = (): HTMLElement => el.querySelector(".ird-cc-toolbar") as HTMLElement;

    beforeEach(() => {
      // drone is 80 days old, CrankItUp 96, and TV1 is in the session.
      vi.setSystemTime(new Date("2026-12-20T12:00:00.000Z"));
    });

    it("offers its controls only while something is remembered, opening on Name and 90 days", () => {
      expect(toolbar().hidden).toBe(true);

      publish(CATALOG);

      expect(toolbar().hidden).toBe(false);
      expect(select(0).value).toBe("name");
      expect(select(1).value).toBe("90");
      expect(Array.from(select(1).options, (o) => [o.value, o.textContent])).toEqual([
        ["30", "30 days"],
        ["90", "90 days"],
        ["180", "6 months"],
        ["365", "1 year"],
      ]);
      expect(Array.from(el.querySelectorAll("label"), (l) => l.control)).toEqual([select(0), select(1)]);
    });

    it("sorts by last seen, keeps the order over a push, and sends nothing", () => {
      publish(CATALOG);
      select(0).focus();
      choose(0, "last-seen");
      expect(rows().map((r) => r.dataset.name)).toEqual(["TV1", "drone", "CrankItUp"]);

      publish({ ...CATALOG, current: null });
      expect(rows().map((r) => r.dataset.name)).toEqual(["TV1", "drone", "CrankItUp"]);
      expect(document.activeElement).toBe(select(0));

      choose(0, "name");
      expect(rows().map((r) => r.dataset.name)).toEqual(["CrankItUp", "drone", "TV1"]);
      expect(send).not.toHaveBeenCalled();
    });

    it("shows the count on the first press and sends the age, never names, on the second", () => {
      publish(CATALOG);
      bulk("unseen").click();
      expect(bulk("unseen").textContent).toBe("Remove 1 group — are you sure?");
      expect(send).not.toHaveBeenCalled();

      bulk("unseen").click();
      expect(send).toHaveBeenCalledExactlyOnceWith("sendToPlugin", { event: "cameraCatalogRemoveUnseen", days: 90 });
      expect(bulk("unseen").textContent).toBe("Remove unseen");
    });

    it("sends the chosen age, and null for Remove all", () => {
      publish(CATALOG);
      choose(1, "30");
      bulk("unseen").click();
      expect(bulk("unseen").textContent).toBe("Remove 2 groups — are you sure?");
      bulk("unseen").click();
      bulk("all").click();
      expect(bulk("all").textContent).toBe("Remove 2 groups — are you sure?");
      bulk("all").click();

      expect(send.mock.calls).toEqual([
        ["sendToPlugin", { event: "cameraCatalogRemoveUnseen", days: 30 }],
        ["sendToPlugin", { event: "cameraCatalogRemoveUnseen", days: null }],
      ]);
    });

    it("disables a button that would remove nothing", () => {
      publish(CATALOG);
      expect(bulk("unseen").disabled).toBe(false);

      choose(1, "365");
      expect(bulk("unseen").disabled).toBe(true);
      expect(bulk("all").disabled).toBe(false);

      // Only the session's own groups are left.
      publish({ ...CATALOG, groups: CATALOG.groups.filter((g) => g.name === "TV1") });
      expect(bulk("all").disabled).toBe(true);
    });

    it("lapses with time, a changed age, another button and a push that changes what goes", () => {
      publish(CATALOG);

      bulk("unseen").click();
      vi.advanceTimersByTime(CAMERA_CATALOG_REMOVE_ARM_MS);
      expect(bulk("unseen").textContent).toBe("Remove unseen");

      bulk("unseen").click();
      choose(1, "30");
      expect(bulk("unseen").textContent).toBe("Remove unseen");

      bulk("unseen").click();
      bulk("all").click();
      expect(bulk("unseen").textContent).toBe("Remove unseen");
      button("drone").click();
      expect(bulk("all").textContent).toBe("Remove all");
      bulk("all").click();
      expect(button("drone").textContent).toBe("Remove");

      publish({ ...CATALOG, current: null });
      expect(bulk("all").textContent).toBe("Remove all");
      expect(send).not.toHaveBeenCalled();
    });

    it("lapses when a push swaps a name though the count stays the same", () => {
      publish(CATALOG);
      bulk("all").click();
      publish({ ...CATALOG, groups: CATALOG.groups.map((g) => (g.name === "drone" ? { ...g, name: "other" } : g)) });

      expect(bulk("all").textContent).toBe("Remove all");
    });

    it("asks again with the new count when a name crosses the age between the presses", () => {
      // CrankItUp is past 90 days; drone gets there four seconds from now.
      vi.setSystemTime(new Date("2026-12-30T11:59:56.000Z"));
      publish(CATALOG);
      bulk("unseen").click();
      expect(bulk("unseen").textContent).toBe("Remove 1 group — are you sure?");

      vi.advanceTimersByTime(5000);
      bulk("unseen").click();
      expect(send).not.toHaveBeenCalled();
      expect(bulk("unseen").textContent).toBe("Remove 2 groups — are you sure?");

      bulk("unseen").click();
      expect(send).toHaveBeenCalledOnce();
    });

    it("keeps its arm and focus over a push that changes nothing it counts", () => {
      publish(CATALOG);
      bulk("all").focus();
      bulk("all").click();
      publish({ ...CATALOG, tracks: CATALOG.tracks.map((t) => ({ ...t, config: "x" })) });

      expect(document.activeElement).toBe(bulk("all"));
      bulk("all").click();
      expect(send).toHaveBeenCalledOnce();
    });

    it("cancels a held Enter's repeats", () => {
      publish(CATALOG);
      const event = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
      bulk("all").dispatchEvent(event);

      expect(event.defaultPrevented).toBe(true);
    });
  });

  describe("a held Enter on Remove (#1653 review)", () => {
    const enter = (repeat: boolean): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true });
      button("drone").dispatchEvent(event);

      return event;
    };

    it("cancels the repeats, so confirming takes a second press", () => {
      publish(CATALOG);

      expect(enter(false).defaultPrevented).toBe(false);
      button("drone").click(); // what the first Enter does
      expect(enter(true).defaultPrevented).toBe(true);
      expect(send).not.toHaveBeenCalled();

      // A separate second press still confirms.
      expect(enter(false).defaultPrevented).toBe(false);
      button("drone").click();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("leaves other keys alone", () => {
      publish(CATALOG);
      const event = new KeyboardEvent("keydown", { key: " ", repeat: true, bubbles: true, cancelable: true });
      button("drone").dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    });
  });

  describe("keyboard focus across a push (#1653 review)", () => {
    it("moves to the same group's new Remove button, which still confirms", () => {
      publish(CATALOG);
      button("drone").focus();
      button("drone").click();
      publish({ ...CATALOG, current: null });

      expect(document.activeElement).toBe(button("drone"));
      expect(button("drone").textContent).toBe("Remove — are you sure?");

      (document.activeElement as HTMLButtonElement).click();
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("keeps a resting button's focus too", () => {
      publish(CATALOG);
      button("TV1").focus();
      publish({ ...CATALOG, current: null });

      expect(document.activeElement).toBe(button("TV1"));
    });

    it("clears the arm, and takes no other button's focus, when the focused group leaves", () => {
      publish(CATALOG);
      button("drone").focus();
      button("drone").click();
      publish({ ...CATALOG, groups: CATALOG.groups.filter((g) => g.name !== "drone") });

      expect(el.contains(document.activeElement)).toBe(false);

      publish(CATALOG);
      expect(button("drone").textContent).toBe("Remove");
    });
  });
});
