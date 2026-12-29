/**
 * The reading copy of `ird` that a view gets (#714, decisions 25 and 26). It
 * notes every value read through it, so that after an update the one question
 * "is anything this key read different now?" is answered without running the
 * view, and no action has to say what it reads.
 *
 * What is noted: each single value, a list's length and items, which keys
 * were listed or asked for, and whether the state was `null`. Once
 * {@link NotedState.close} has been called the copy refuses every read, since
 * a read made later would not be noted.
 */

/** One question asked of the state, and the way to ask it again. */
interface Note {
  /** From the state down to what was asked about. */
  readonly path: readonly string[];
  readonly ask: "value" | "keys" | "has";
}

/** What a question answers when the way to it is gone. Equal only to itself. */
const GONE = Symbol("gone");
/** What a value that is a list or an object answers: its own values are noted one by one. */
const NESTED = Symbol("nested");
/**
 * What a question answers when the sim's reading of it throws. Equal to itself,
 * so a reading that keeps failing is no change and one that works again is.
 */
const FAILED = Symbol("failed");

function isNested(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Never throws: one failing value must not stop the check of the others. */
function answerOf(note: Note, state: unknown): unknown {
  try {
    return readAnswer(note, state);
  } catch {
    return FAILED;
  }
}

function readAnswer({ path, ask }: Note, state: unknown): unknown {
  const parents = ask === "keys" ? path.length : path.length - 1;
  let at: unknown = state;

  for (let step = 0; step < parents; step++) {
    if (!isNested(at)) return GONE;

    at = (at as Record<string, unknown>)[path[step]];
  }

  if (path.length === 0 && ask === "value") return isNested(at) ? NESTED : at;

  if (!isNested(at)) return GONE;

  if (ask === "keys") return JSON.stringify(Object.keys(at));

  const last = path[path.length - 1];

  if (ask === "has") return last in at;

  const value = (at as Record<string, unknown>)[last];

  return isNested(value) ? NESTED : value;
}

export class NotedState<State extends object> {
  /** The reading copy, or `null` when the state is. */
  readonly reading: State | null;
  private readonly notes = new Map<string, Note>();
  private readonly answers = new Map<string, unknown>();
  private isClosed = false;

  constructor(private readonly state: State | null) {
    this.note([], "value");
    this.reading = state === null ? null : this.copyOf(state, []);
  }

  /** Ends the reading: from here on the copy throws. */
  close(): void {
    this.isClosed = true;
  }

  /** Whether `next` gives every answer this reading got. */
  isSameIn(next: State | null): boolean {
    if (next === this.state) return true;

    for (const [id, note] of this.notes) {
      if (!Object.is(this.answers.get(id), answerOf(note, next))) return false;
    }

    return true;
  }

  /** Takes over what `other` asked, answered from this reading's own state. */
  adopt(other: NotedState<State>): void {
    for (const { path, ask } of other.notes.values()) this.note(path, ask);
  }

  private note(path: readonly string[], ask: Note["ask"]): void {
    const id = `${ask}:${JSON.stringify(path)}`;

    if (this.notes.has(id)) return;

    const note: Note = { path, ask };

    this.notes.set(id, note);
    this.answers.set(id, answerOf(note, this.state));
  }

  private requireOpen(): void {
    if (this.isClosed) throw new Error("ird was read after the function it was given to had returned; don't keep it");
  }

  /**
   * The copy of one object or list. Its target is an empty shell rather than
   * the frozen original, because a proxy may not answer for a frozen object's
   * own values with anything but those values.
   */
  private copyOf<Value extends object>(original: Value, path: readonly string[]): Value {
    const nested = new Map<string, object>();

    const read = (key: string): unknown => {
      this.requireOpen();

      const at = [...path, key];
      let value: unknown;

      try {
        value = (original as Record<string, unknown>)[key];
      } catch (error) {
        this.note(at, "value");

        throw error;
      }

      // A list's methods read the list through this copy, so they need no note.
      if (typeof value === "function") return value;

      this.note(at, "value");

      if (!isNested(value)) return value;

      const copy = nested.get(key) ?? this.copyOf(value, at);

      nested.set(key, copy);

      return copy;
    };

    const refuse = (): never => {
      throw new TypeError("ird can't be changed");
    };

    return new Proxy((Array.isArray(original) ? [] : {}) as Value, {
      get: (_shell, key) => {
        if (typeof key === "string") return read(key);

        this.requireOpen();

        return Reflect.get(original, key);
      },
      has: (_shell, key) => {
        this.requireOpen();

        if (typeof key === "string") this.note([...path, key], "has");

        return Reflect.has(original, key);
      },
      ownKeys: () => {
        this.requireOpen();
        this.note(path, "keys");

        return Reflect.ownKeys(original);
      },
      getOwnPropertyDescriptor: (shell, key) => {
        this.requireOpen();

        if (typeof key === "string") this.note([...path, key], "has");

        if (typeof key !== "string" || !Object.hasOwn(original, key)) return undefined;

        // A list's length is its shell's own fixed property, so it must be answered as one.
        if (Object.hasOwn(shell, key)) {
          return { value: read(key), writable: true, enumerable: false, configurable: false };
        }

        return { get: () => read(key), enumerable: true, configurable: true };
      },
      set: refuse,
      defineProperty: refuse,
      deleteProperty: refuse,
      setPrototypeOf: refuse,
      preventExtensions: refuse,
    });
  }
}
