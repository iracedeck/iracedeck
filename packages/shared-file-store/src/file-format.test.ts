import { describe, expect, it } from "vitest";

import { createFileFormat } from "./file-format.js";
import { NOTES, type NotesHead, type NotesSections, type Topic } from "./notes-store.test-support.js";

const TOPIC: Topic = { sim: "sima", owner: "owner_1", id: 7, name: "tyres" };
const format = createFileFormat<Topic, NotesHead, NotesSections>(NOTES);
const FILE =
  '{"version":1,"sim":"sima","id":7,"name":"tyres","words":{"version":1,"values":["a"]},"numbers":{"version":1,"values":["1"]}}';

function read(text: string) {
  const result = format.parse(text);

  if (result.kind !== "ok") throw new Error(`read as ${result.kind}`);

  return result;
}

describe("a shared file's format", () => {
  it("reads the head and the sections, a leading BOM tolerated", () => {
    expect(read(`\uFEFF${FILE}`)).toEqual({ kind: "ok", file: JSON.parse(FILE), newer: {} });
  });

  it.each([
    ["not JSON", "{", /JSON/],
    ["not an object", "[]", /not a JSON object/],
    ["no version", '{"sim":"sima"}', /no envelope version/],
    ["a head the store refuses", '{"version":1,"sim":"sima"}', /no topic/],
    ["a malformed section", FILE.replace('"values":["1"]', '"values":1'), /malformed numbers section/],
  ])("calls a file corrupt for %s", (_name, text, message) => {
    const result = format.parse(text);

    expect(result.kind).toBe("corrupt");
    expect(String((result as { error: unknown }).error)).toMatch(message);
  });

  it("leaves a newer build's file alone, whatever else it holds", () => {
    expect(format.parse('{"version":2}')).toEqual({ kind: "newerVersion", version: 2 });
  });

  it("keeps a newer build's section out of the file and puts it back as it was", () => {
    const text = FILE.replace('{"version":1,"values":["1"]}', '{"version":5,"z":1,"a":2}');
    const { file, newer } = read(text);

    expect(file.numbers).toBeUndefined();
    expect(newer).toEqual({ numbers: { version: 5, raw: { version: 5, z: 1, a: 2 } } });
    expect(format.serialize(format.build(file, TOPIC, { words: file.words! }), newer)).toBe(`${text}\n`);
  });

  it("carries every key it does not know, after its own, and takes the head from the identity", () => {
    const { file } = read(FILE.replace("{", '{"later":[1],'));
    const renamed = format.build(file, { ...TOPIC, name: "brakes" }, {});

    expect(format.serialize(renamed)).toBe('{"version":1,"sim":"sima","id":7,"name":"brakes","later":[1]}\n');
  });

  it("tells a missing file from one that cannot be read", () => {
    const failing = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };

    expect(format.read("x", failing("ENOENT"))).toEqual({ kind: "absent" });
    expect(format.read("x", failing("EBUSY")).kind).toBe("unreadable");
  });
});
