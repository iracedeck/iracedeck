/**
 * How the autocomplete's list is narrowed (#2181): pure functions, no DOM.
 */

/** One row: the value a pick stores, and the text the row shows. */
export interface AutocompleteItem {
  readonly value: string;
  readonly label: string;
}

/** Rows under one heading; a group without a label has none. */
export interface AutocompleteGroup {
  readonly label?: string;
  readonly items: readonly AutocompleteItem[];
}

/** Letters that carry no separable accent, so Unicode decomposition leaves them alone. */
const UNDECOMPOSED_LETTERS: Readonly<Record<string, string>> = {
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ß: "ss",
  ı: "i",
};

/** `text` as it is compared: lowercase, accents removed, outer spaces trimmed. */
export function foldForSearch(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[æœøłđðþßı]/g, (letter) => UNDECOMPOSED_LETTERS[letter]);
}

/** The groups with only the rows containing `query`, a group left with none dropped. An empty query keeps every row. */
export function filterGroups(groups: readonly AutocompleteGroup[], query: string): AutocompleteGroup[] {
  const wanted = foldForSearch(query);

  return groups
    .map((group) => ({
      ...group,
      items: wanted === "" ? group.items : group.items.filter((item) => foldForSearch(item.label).includes(wanted)),
    }))
    .filter((group) => group.items.length > 0);
}

/** The row to highlight for `query`: the first that starts with it, else the first, else -1. */
export function bestMatchIndex(items: readonly AutocompleteItem[], query: string): number {
  if (items.length === 0) return -1;

  const wanted = foldForSearch(query);
  const starting = items.findIndex((item) => foldForSearch(item.label).startsWith(wanted));

  return starting === -1 ? 0 : starting;
}
