import { describe, expect, it } from "vitest";
import { z } from "zod";

import { SettingsMapSchema } from "./install-report.js";
import { closedValuesAt, MAX_REPORTABLE_NUMBER_RANGE, reportableValues, reportedEnumValue } from "./reportable.js";
import { USAGE_META_CLOSED_OUTPUT_KEY, usageMeta } from "./usage-meta.js";

/** The union-into-transform shape every boolean global setting has. */
const toggle = (fallback: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .transform((value) => value === true || value === "true")
    .default(fallback);

const MODES = ["always", "required", "never"] as const;
const parseMode = (value: boolean | string): string => (value === true ? "always" : value === false ? "never" : value);

/** One field per row of spec §4's table, and the metadata cases. */
const Synthetic = z
  .object({
    // Reported
    plainBoolean: z.boolean().default(false),
    toggle: toggle(true),
    caughtToggle: toggle(false).catch(false),
    mode: z.enum(MODES).default("always").catch("always"),
    volume: z.number().min(0).max(100).default(50),
    coercedSlider: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().min(-50).max(50).default(0).catch(0),
    ),
    widestRange: z.number().min(0).max(MAX_REPORTABLE_NUMBER_RANGE),
    exclusiveBounds: z.number().gt(0).lt(10),
    nullableBoolean: z.boolean().nullable(),
    optionalEnum: z.enum(["a", "b"]).optional(),
    readonlyBoolean: z.boolean().readonly(),
    // Not reported, by type
    freeText: z.string().default(""),
    caughtText: z.preprocess((value) => (value === "" ? undefined : value), z.string().default("127.0.0.1").catch("x")),
    port: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().min(1).max(65535).default(8888),
    ),
    tooWide: z
      .number()
      .min(0)
      .max(MAX_REPORTABLE_NUMBER_RANGE + 1),
    minOnly: z.number().min(0),
    maxOnly: z.number().max(100),
    unbounded: z.number(),
    textLiteral: z.literal("fixed"),
    numberLiteral: z.literal(3),
    record: z.record(z.string(), z.boolean()),
    array: z.array(z.boolean()),
    union: z.union([z.boolean(), z.string()]),
    stringToBoolean: z.string().transform((value) => value.length > 3),
    transformToText: z.union([z.boolean(), z.string()]).transform(parseMode),
    // Metadata
    neverBoolean: z.boolean().meta(usageMeta.never()),
    neverOuter: z.number().min(0).max(10).default(5).catch(5).meta(usageMeta.never()),
    neverBeforeCheck: z.number().meta(usageMeta.never()).min(0).max(10),
    neverOnInputSide: z
      .union([z.boolean(), z.string()])
      .meta(usageMeta.never())
      .transform((value) => value === true),
    closedTransform: z
      .union([z.boolean(), z.string()])
      .transform(parseMode)
      .default("always")
      .meta(usageMeta.closedOutput(MODES)),
    closedString: z.string().meta(usageMeta.closedOutput(["a", "b"])),
    // Nesting
    dial: z.object({
      pressAction: z.enum(["mute", "volume-up"]),
      title: z.string().default(""),
      inner: z.object({ deep: z.boolean(), label: z.string() }),
    }),
    neverObject: z.object({ secret: z.boolean() }).meta(usageMeta.never()),
    closedObject: z.object({ flag: z.boolean() }).meta(usageMeta.closedOutput(["a"])),
  })
  .loose();

const INPUT = {
  plainBoolean: true,
  toggle: "false",
  caughtToggle: 42,
  mode: "required",
  volume: 70,
  coercedSlider: "12",
  widestRange: MAX_REPORTABLE_NUMBER_RANGE,
  exclusiveBounds: 9.5,
  nullableBoolean: false,
  optionalEnum: "b",
  readonlyBoolean: true,
  freeText: "Jane Doe",
  caughtText: "192.168.1.20",
  port: "9000",
  tooWide: 5,
  minOnly: 5,
  maxOnly: 5,
  unbounded: 5,
  textLiteral: "fixed",
  numberLiteral: 3,
  record: { someone: true },
  array: [true],
  union: "free text",
  stringToBoolean: "long enough",
  transformToText: "required",
  neverBoolean: true,
  neverOuter: 7,
  neverBeforeCheck: 3,
  neverOnInputSide: true,
  closedTransform: "required",
  closedString: "a",
  dial: { pressAction: "mute", title: "My Title", inner: { deep: true, label: "Inner Label" } },
  neverObject: { secret: true },
  closedObject: { flag: true },
  _lastSeenVersion: "3.10.0",
  passthroughFlag: true,
};

describe("reportableValues over a schema covering every row of the type rule", () => {
  const parsed = Synthetic.parse(INPUT);
  const reported = reportableValues(Synthetic, parsed);

  it("reports exactly the admitted paths and their parsed values", () => {
    expect(reported).toEqual({
      plainBoolean: true,
      toggle: false,
      caughtToggle: false,
      mode: "required",
      volume: 70,
      coercedSlider: 12,
      widestRange: MAX_REPORTABLE_NUMBER_RANGE,
      exclusiveBounds: 9.5,
      nullableBoolean: false,
      optionalEnum: "b",
      readonlyBoolean: true,
      closedTransform: "required",
      closedString: "a",
      "dial.pressAction": "mute",
      "dial.inner.deep": true,
    });
  });

  it("validates as an install report's settings", () => {
    expect(SettingsMapSchema.safeParse(reported).success).toBe(true);
  });

  it("carries no free string, unbounded number or passthrough value (with the detector's control)", () => {
    const sentinels = ["Jane Doe", "192.168.1.20", "free text", "My Title", "Inner Label", "3.10.0", "someone"];
    const sentinelNumbers = [9000];
    const leaks = (value: unknown): string[] => {
      const text = JSON.stringify(value);

      return [
        ...sentinels.filter((sentinel) => text.includes(JSON.stringify(sentinel))),
        ...sentinelNumbers.filter((sentinel) => text.includes(String(sentinel))),
      ].map(String);
    };

    // Control: the detector finds every sentinel in the parsed settings, so finding none below means something.
    expect(leaks(parsed).sort()).toEqual([...sentinels, ...sentinelNumbers.map(String)].sort());
    expect(leaks(reported)).toEqual([]);
  });

  it("never reads a passthrough key, though the parse kept it", () => {
    // Control: the loose schema kept both keys.
    expect(parsed).toMatchObject({ _lastSeenVersion: "3.10.0", passthroughFlag: true });
    expect(Object.keys(reported)).not.toContain("passthroughFlag");
    expect(Object.keys(reported)).not.toContain("_lastSeenVersion");
  });

  it("judges a transform on the value it produced: a boolean from a boolean input, nothing else", () => {
    // `transformToText` and `stringToBoolean` are both transforms; only the closed widening admits one of them.
    expect(parsed.transformToText).toBe("required");
    expect(parsed.stringToBoolean).toBe(true);
    expect(reported).not.toHaveProperty("transformToText");
    expect(reported).not.toHaveProperty("stringToBoolean");
    expect(reported).toHaveProperty("toggle", false);
  });

  it("keeps a nested path when its parent object is fine, and drops a never() object whole", () => {
    expect(reported).toHaveProperty(["dial.inner.deep"], true);
    expect(Object.keys(reported).filter((path) => path.startsWith("neverObject"))).toEqual([]);
    expect(Object.keys(reported).filter((path) => path.startsWith("closedObject"))).toEqual([]);
  });
});

describe("reportableValues, leaf by leaf", () => {
  const single = (schema: z.ZodType, value: unknown) => reportableValues(z.object({ field: schema }), { field: value });

  it.each([
    ["a boolean", z.boolean(), true],
    ["an enum member", z.enum(["a", "b"]), "b"],
    ["a numeric enum member", z.enum({ One: 1, Two: 2 }), 2],
    ["a number on the lower bound", z.number().min(0).max(100), 0],
    ["a number on the upper bound", z.number().min(0).max(100), 100],
  ])("reports %s", (_label, schema, value) => {
    expect(single(schema, value)).toEqual({ field: value });
  });

  it.each([
    ["a non-boolean value in a boolean field", z.boolean(), "true"],
    ["null in a nullable boolean", z.boolean().nullable(), null],
    ["a non-member in an enum", z.enum(["a", "b"]), "c"],
    ["an enum member outside the wire grammar", z.enum(["a", "Free text"]), "Free text"],
    ["a number below range", z.number().min(0).max(100), -1],
    ["a number above range", z.number().min(0).max(100), 101],
    ["a number on an exclusive bound", z.number().gt(0).lt(10), 0],
    ["NaN", z.number().min(0).max(100), Number.NaN],
    ["Infinity", z.number().min(0).max(100), Number.POSITIVE_INFINITY],
    ["a number with infinite bounds", z.number().min(Number.NEGATIVE_INFINITY).max(0), -5],
    ["a number in a string field", z.string(), 5],
    ["a boolean in a union", z.union([z.boolean(), z.number()]), true],
    ["a boolean through a transform from a string", z.string().transform((value) => value === "y"), true],
    ["a boolean through a transform from a number", z.number().transform((value) => value > 0), true],
    ["a lazy boolean", z.lazy(() => z.boolean()), true],
    ["a closed-output value not in its list", z.string().meta(usageMeta.closedOutput(["a"])), "b"],
    ["a boolean marked never", z.boolean().meta(usageMeta.never()), true],
  ])("does not report %s", (_label, schema, value) => {
    expect(single(schema, value)).toEqual({});
  });

  it("follows a pipe whose output is a boolean schema from a boolean input", () => {
    expect(single(z.boolean().pipe(z.boolean()), true)).toEqual({ field: true });
    expect(single(toggle(false).pipe(z.boolean()), true)).toEqual({ field: true });
  });

  it.each([
    [
      "a boolean schema piped from a string transform",
      z
        .string()
        .transform((value) => value === "yes")
        .pipe(z.boolean()),
    ],
    ["a coercing boolean piped from a string", z.string().pipe(z.coerce.boolean())],
    ["a boolean schema piped from a number", z.number().pipe(z.coerce.boolean())],
    [
      "a boolean transform whose own input was derived from a string",
      z
        .string()
        .transform((value) => value === "yes")
        .pipe(z.boolean().transform((value) => !value)),
    ],
    [
      "a boolean schema after a boolean step, at the end of a chain that began with a string",
      z
        .string()
        .transform((value) => value.length > 3)
        .pipe(z.boolean())
        .pipe(z.boolean()),
    ],
  ])("does not report %s: a bit derived from user text", (_label, schema) => {
    expect(single(schema, true)).toEqual({});
  });

  it.each([
    ["a bounded number parsed from text", z.string().transform(Number).pipe(z.number().int().min(0).max(9999))],
    [
      "a coerced bounded number piped from a string",
      // Typed as a plain pipe: zod's `.pipe` wants a target that takes a string, which a coerced number does at run time.
      z.string().pipe(z.coerce.number().min(0).max(9999) as z.ZodType<number, string>),
    ],
    [
      "a bounded number computed from text and passed on",
      z
        .string()
        .transform((value) => value.length)
        .pipe(z.number())
        .pipe(z.number().min(0).max(9999)),
    ],
    ["a preprocessed number the preprocess computes (no coercion)", z.preprocess(String, z.number().min(0).max(9999))],
  ])("does not report %s: a number derived from user text", (_label, schema) => {
    expect(single(schema, 42)).toEqual({});
  });

  it.each([
    ["a direct bounded number", z.number().min(0).max(9999)],
    ["a coerced slider", z.coerce.number().min(0).max(9999)],
    [
      "a preprocessed coerced slider",
      z.preprocess((value) => (value === "" ? undefined : value), z.coerce.number().min(0).max(9999).default(0)),
    ],
    ["a number piped from a number", z.number().pipe(z.number().min(0).max(9999))],
    [
      "a number piped from a union holding a number",
      z.union([z.number(), z.string()]).transform(Number).pipe(z.number().min(0).max(9999)),
    ],
  ])("reports %s", (_label, schema) => {
    expect(single(schema, 42)).toEqual({ field: 42 });
  });

  it.each([
    [
      "on the output of a pipe that is itself the input of a later pipe",
      z.boolean().pipe(z.boolean().meta(usageMeta.never())).pipe(z.boolean()),
    ],
    [
      "on the input of a pipe that is itself the input of a later pipe",
      z.boolean().meta(usageMeta.never()).pipe(z.boolean()).pipe(z.boolean()),
    ],
    [
      "inside a pipe on the output side",
      z.boolean().pipe(z.boolean().pipe(z.boolean().meta(usageMeta.never())).pipe(z.boolean())),
    ],
    [
      "under a wrapper in the middle of the chain",
      z.boolean().pipe(z.boolean().meta(usageMeta.never()).readonly()).pipe(z.boolean()),
    ],
  ])("honours never() %s", (_label, schema) => {
    expect(single(schema, true)).toEqual({});
  });

  it("widens a boolean field with a closed list without losing its booleans", () => {
    const schema = toggle(false).meta(usageMeta.closedOutput(["maybe"]));

    expect(single(schema, true)).toEqual({ field: true });
    expect(single(schema, "maybe")).toEqual({ field: "maybe" });
    expect(single(schema, "anything else")).toEqual({});
  });

  it("lets never() win over a closed list on the same field", () => {
    const schema = z
      .string()
      .meta(usageMeta.closedOutput(["a"]))
      .optional()
      .meta(usageMeta.never());

    expect(single(schema, "a")).toEqual({});
  });

  it("keeps never() when a later .meta() on the same schema writes a closed list, in either order", () => {
    const neverThenClosed = z
      .string()
      .meta(usageMeta.never())
      .meta(usageMeta.closedOutput(["a"]));
    const closedThenNever = z
      .string()
      .meta(usageMeta.closedOutput(["a"]))
      .meta(usageMeta.never());

    // Control: the closed list alone admits "a".
    expect(single(z.string().meta(usageMeta.closedOutput(["a"])), "a")).toEqual({ field: "a" });
    expect(single(neverThenClosed, "a")).toEqual({});
    expect(single(closedThenNever, "a")).toEqual({});
  });

  it("loses never() written before .strict() or an enum .exclude() (the documented limitation: apply it last)", () => {
    const port = z.object({ port: z.number().min(1).max(9000) });
    const lostOnObject = z.object({ dial: port.meta(usageMeta.never()).strict() });
    const keptOnObject = z.object({ dial: port.strict().meta(usageMeta.never()) });
    const options = z.enum(["a", "b", "c"]);

    expect(reportableValues(lostOnObject, { dial: { port: 4242 } })).toEqual({ "dial.port": 4242 });
    expect(reportableValues(keptOnObject, { dial: { port: 4242 } })).toEqual({});
    expect(single(options.meta(usageMeta.never()).exclude(["c"]), "a")).toEqual({ field: "a" });
    expect(single(options.exclude(["c"]).meta(usageMeta.never()), "a")).toEqual({});
  });

  it("reports an integer as it is and rounds any other number to one decimal place", () => {
    const bounded = z.number().min(-100).max(100);

    expect(single(bounded, 42)).toEqual({ field: 42 });
    expect(single(bounded, 12.3456789)).toEqual({ field: 12.3 });
    expect(single(bounded, -12.36)).toEqual({ field: -12.4 });
    expect(single(bounded, 0.05)).toEqual({ field: 0.1 });
    expect(Object.is(single(bounded, -0.04).field, 0)).toBe(true);
    expect(single(z.enum({ One: 1, Two: 2 }), 2)).toEqual({ field: 2 });
  });

  it("fails closed on a hand-crafted directive that would admit a free string", () => {
    const forged = { [USAGE_META_CLOSED_OUTPUT_KEY]: { kind: "closed-output", values: ["Jane Doe"] } };

    // Control: without the forged directive the boolean field is reported.
    expect(single(z.boolean(), true)).toEqual({ field: true });
    expect(single(z.string().meta(forged), "Jane Doe")).toEqual({});
    expect(single(z.boolean().meta(forged), true)).toEqual({});
  });

  it("gives nothing for a root that is not an object, a parsed value that is not one, or a root directive", () => {
    expect(reportableValues(z.boolean(), true)).toEqual({});
    expect(reportableValues(z.object({ a: z.boolean() }), null)).toEqual({});
    expect(reportableValues(z.object({ a: z.boolean() }), [true])).toEqual({});
    expect(reportableValues(z.object({ a: z.boolean() }).meta(usageMeta.never()), { a: true })).toEqual({});
    // Control: the same object without the directive.
    expect(reportableValues(z.object({ a: z.boolean() }), { a: true })).toEqual({ a: true });
  });

  it("reads only own keys of the parsed value", () => {
    const parsed = Object.create({ inherited: true }) as Record<string, unknown>;

    expect(reportableValues(z.object({ inherited: z.boolean() }), parsed)).toEqual({});
  });

  it("leaves out a key the wire's path grammar refuses", () => {
    const schema = z.object({ "bad key": z.boolean(), _hidden: z.boolean(), fine: z.boolean() });

    expect(reportableValues(schema, { "bad key": true, _hidden: true, fine: true })).toEqual({ fine: true });
  });
});

describe("closedValuesAt and reportedEnumValue", () => {
  const Action = z.object({
    mode: z.enum(["add-fuel", "clear-fuel"]).default("add-fuel"),
    title: z.string(),
    hidden: z.enum(["a", "b"]).meta(usageMeta.never()),
    focus: z.union([z.boolean(), z.string()]).transform(parseMode).meta(usageMeta.closedOutput(MODES)),
    dial: z.object({ mode: z.enum(["volume", "mute"]).catch("volume") }).optional(),
  });

  it("finds an enum's members at a top-level and a dotted path", () => {
    expect(closedValuesAt(Action, "mode")).toEqual(["add-fuel", "clear-fuel"]);
    expect(closedValuesAt(Action, "dial.mode")).toEqual(["volume", "mute"]);
  });

  it("finds a closed-output list", () => {
    expect(closedValuesAt(Action, "focus")).toEqual(MODES);
  });

  it.each(["title", "hidden", "missing", "dial", "dial.missing", "mode.deeper", ""])(
    "finds no closed list at %j",
    (path) => {
      expect(closedValuesAt(Action, path)).toBeNull();
    },
  );

  it("finds no closed list behind a never() in the middle of a pipe chain", () => {
    const chained = z.object({
      mode: z
        .string()
        .pipe(z.string().meta(usageMeta.never()))
        .pipe(z.enum(["a", "b"])),
    });

    expect(closedValuesAt(chained, "mode")).toBeNull();
    expect(reportedEnumValue(chained, "mode", "a")).toBe("other");
  });

  it("reports a member as itself", () => {
    expect(reportedEnumValue(Action, "mode", "clear-fuel")).toBe("clear-fuel");
    expect(reportedEnumValue(Action, "dial.mode", "mute")).toBe("mute");
  });

  it.each([
    ["mode", "Jane Doe"],
    ["mode", 3],
    ["mode", undefined],
    ["title", "anything"],
    ["hidden", "a"],
    ["missing", "add-fuel"],
  ])("reports %s = %j as other", (path, value) => {
    expect(reportedEnumValue(Action, path, value)).toBe("other");
  });
});
