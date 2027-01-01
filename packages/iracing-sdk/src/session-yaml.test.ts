import { describe, expect, it } from "vitest";

import { isLegacySessionString, parseSessionInfoYaml } from "./session-yaml.js";

// Cut from a live dump: EURO NASCAR V8GP, Adelaide, iRacing build 2026.10.01.01 (#1461)
const EURO_NASCAR_CAR_SETUP = [
  "---",
  "DriverInfo:",
  " DriverCarIdx: 0",
  " Drivers:",
  " - CarIdx: 0",
  '   CarNumber: "46"',
  "CarSetup:",
  " UpdateCount: 1",
  " Tires:",
  "  TireType:",
  "   TireType: Dry",
  " Tires:",
  "  LeftFront:",
  "   ColdPressure: 159 kPa",
  "   TreadRemaining: 100%, 100%, 100%",
  " Chassis:",
  "  Rear:",
  "   FuelFillTo: 50.0 L",
  "",
  "...",
  "",
].join("\n");

describe("parseSessionInfoYaml", () => {
  it("merges the Euro NASCAR's two CarSetup.Tires sections, keeping both", () => {
    const { info, repeatedKeys } = parseSessionInfoYaml(EURO_NASCAR_CAR_SETUP);
    const setup = info?.CarSetup as Record<string, any>;

    expect(setup.Tires.TireType.TireType).toBe("Dry");
    expect(setup.Tires.LeftFront.ColdPressure).toBe("159 kPa");
    expect(setup.Chassis.Rear.FuelFillTo).toBe("50.0 L");
    expect((info?.DriverInfo as Record<string, any>).Drivers[0].CarNumber).toBe("46");
    expect(repeatedKeys).toEqual(["CarSetup.Tires"]);
  });

  it("merges repeats nested inside the merged maps", () => {
    const yaml = ["A:", " B:", "  X: 1", "  Y: 1", " B:", "  Y: 2", "  Z: 3", ""].join("\n");

    const { info, repeatedKeys } = parseSessionInfoYaml(yaml);

    expect(info).toEqual({ A: { B: { X: 1, Y: 2, Z: 3 } } });
    expect(repeatedKeys).toEqual(["A.B", "A.B.Y"]);
  });

  it("lets the later value win when a repeat is not two maps", () => {
    const { info, repeatedKeys } = parseSessionInfoYaml("A:\n B: 1\n B: 2\n");

    expect(info).toEqual({ A: { B: 2 } });
    expect(repeatedKeys).toEqual(["A.B"]);
  });

  it("merges repeats inside sequence items and reports each path once", () => {
    const yaml = ["Drivers:", "- N: 1", "  N: 2", "- N: 3", "  N: 4", ""].join("\n");

    const { info, repeatedKeys } = parseSessionInfoYaml(yaml);

    expect(info).toEqual({ Drivers: [{ N: 2 }, { N: 4 }] });
    expect(repeatedKeys).toEqual(["Drivers[].N"]);
  });

  it("reports nothing for YAML with no repeats", () => {
    const { info, repeatedKeys } = parseSessionInfoYaml("WeekendInfo:\n TrackName: Spa\n");

    expect(info).toEqual({ WeekendInfo: { TrackName: "Spa" } });
    expect(repeatedKeys).toEqual([]);
  });

  it("throws on text that is not YAML", () => {
    expect(() => parseSessionInfoYaml("WeekendInfo:\n TrackName: spa\n]")).toThrow();
  });
});

// Cut from dumps of one test league in both modes, with made-up names (#1916)
const drivers = (...names: Record<string, string>[]): string =>
  [
    "---",
    "WeekendInfo:",
    " TrackName: spa",
    " TrackConfigName: ",
    "DriverInfo:",
    " DriverCarIdx: 0",
    " Drivers:",
    ...names.flatMap((fields, i) => [
      ` - CarIdx: ${i}`,
      ...Object.entries(fields).map(([key, value]) => `   ${key}: ${value}`),
      "   IRating: 1500",
    ]),
    "...",
    "",
  ].join("\n");

const driverOf = (yaml: string, index = 0): Record<string, unknown> =>
  (parseSessionInfoYaml(yaml).info?.DriverInfo as { Drivers: Record<string, unknown>[] }).Drivers[index];

describe("parseSessionInfoYaml on iRacing's legacy, unquoted session string (#1916)", () => {
  it("keeps the whole session when a name override left a value YAML refuses", () => {
    const yaml = drivers(
      { UserName: "Mikko Virtanen", AbbrevName: "Virtanen, M", Initials: "MV" },
      { UserName: "Carla Rossi *", AbbrevName: " , C", Initials: "C" },
      { UserName: "* * * *", AbbrevName: "%/", Initials: "**" },
    );
    const { info, repairedKeys } = parseSessionInfoYaml(yaml);

    expect((info?.WeekendInfo as Record<string, unknown>).TrackName).toBe("spa");
    expect(driverOf(yaml, 0)).toMatchObject({ UserName: "Mikko Virtanen", AbbrevName: "Virtanen, M", IRating: 1500 });
    expect(driverOf(yaml, 1)).toMatchObject({ UserName: "Carla Rossi *", AbbrevName: ", C", IRating: 1500 });
    expect(driverOf(yaml, 2)).toMatchObject({ UserName: "* * * *", AbbrevName: "%/", Initials: "**" });
    expect([...repairedKeys].sort()).toEqual([
      "DriverInfo.Drivers[].AbbrevName",
      "DriverInfo.Drivers[].Initials",
      "DriverInfo.Drivers[].UserName",
    ]);
  });

  it.each([
    ["Team #7", "Team #7"],
    ["0", "0"],
    ["Null", "Null"],
    ["true", "true"],
    ["[Clan] Racing", "[Clan] Racing"],
    ["Racing: Team", "Racing: Team"],
    ["*crew", "*crew"],
    ["| x", "| x"],
    ["Back\\slash #1", "Back\\slash #1"],
    ['"Ace" Racing', '"Ace" Racing'],
    ["'Ace'", "'Ace'"],
    ["Équipe #2", "Équipe #2"],
  ])("reads the text field %s as its whole text and reports it", (bare, text) => {
    const yaml = drivers({ TeamName: bare });

    expect(driverOf(yaml).TeamName).toBe(text);
    expect(parseSessionInfoYaml(yaml).repairedKeys).toEqual(["DriverInfo.Drivers[].TeamName"]);
  });

  it.each(["Mikko Virtanen", "O'Neill, J", "Équipe Test", "C:\\telemetry\\run 1.ibt", "46 Racing"])(
    "does not report %s, which reads the same bare",
    (name) => {
      const yaml = drivers({ TeamName: name });

      expect(driverOf(yaml).TeamName).toBe(name);
      expect(parseSessionInfoYaml(yaml).repairedKeys).toEqual([]);
    },
  );

  it("repairs a string with CRLF line ends", () => {
    const yaml = drivers({ AbbrevName: " , C", TeamName: "Team #7" }).replaceAll("\n", "\r\n");

    expect(driverOf(yaml)).toMatchObject({ AbbrevName: ", C", TeamName: "Team #7", IRating: 1500 });
  });

  it("leaves a UTF-8-mode string as it is", () => {
    const yaml = drivers({ UserName: '"Carla Rossi *"', AbbrevName: '" , C"', TeamName: '"Team #7"', Initials: '""' });

    expect(driverOf(yaml)).toMatchObject({ UserName: "Carla Rossi *", AbbrevName: " , C", TeamName: "Team #7" });
    expect(parseSessionInfoYaml(yaml).repairedKeys).toEqual([]);
  });

  it("repairs a key it does not know once its value fails, on every line that needs it, and no other", () => {
    const yaml = drivers(
      { HelmetText: ", x" },
      { HelmetText: "12" },
      { HelmetText: "[unclosed" },
      { HelmetText: "ok" },
    );

    expect([0, 1, 2, 3].map((i) => driverOf(yaml, i).HelmetText)).toEqual([", x", 12, "[unclosed", "ok"]);
    expect(parseSessionInfoYaml(yaml).repairedKeys).toEqual(["DriverInfo.Drivers[].HelmetText"]);
  });

  it("repairs an alias no line is named for, and a quoted value with a broken escape", () => {
    expect(driverOf(drivers({ HelmetText: "*star" })).HelmetText).toBe("*star");
    expect(driverOf(drivers({ TelemetryDiskFile: '"C:\\Users\\x.ibt"' })).TelemetryDiskFile).toBe("C:\\Users\\x.ibt");
  });

  it("quotes a key it was told of before the first parse, and tells of one it finds", () => {
    const found = new Set<string>();

    parseSessionInfoYaml(drivers({ HelmetText: ", x" }), found);
    expect([...found]).toEqual(["HelmetText"]);

    const { repairedKeys } = parseSessionInfoYaml(drivers({ HelmetText: ", y" }), found);
    expect(repairedKeys).toEqual(["DriverInfo.Drivers[].HelmetText"]);
  });

  it("tells the two modes apart by whether text is quoted", () => {
    expect(isLegacySessionString(drivers({ UserName: "Carla Rossi" }))).toBe(true);
    expect(isLegacySessionString('WeekendInfo:\n TrackName: "spa"\n TrackCity: ""\n TrackID: 1\n')).toBe(false);
  });

  it("gives up on the 21st unknown key", () => {
    const broken = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`Key${i}`, ", x"]));

    expect(driverOf(drivers(broken(20))).Key19).toBe(", x");
    expect(() => parseSessionInfoYaml(drivers(broken(21)))).toThrow();
  });
});
