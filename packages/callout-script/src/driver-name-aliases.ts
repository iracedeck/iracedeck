/**
 * Driver-name aliases (#1580): spellings of a first name that are SPOKEN as
 * another name in the list, and so play that name's clips rather than clips of
 * their own; and, in a map of its own, the names close enough to another one
 * to call a driver by (#2178).
 *
 * A driver name is a slug — the `<name>` of `voice/<voice>/names/<name>.mp3`
 * and, in a pack that records whole greetings, of a pool in each greeting group. Equivalence of spellings is a
 * fact about the name, not about the voice (Geoff is said "Jeff" whichever
 * engineer says it), so one map serves every voice, a third-party pack that
 * records `jeff` serves Geoff users with no work of its own, and a pack that
 * records the alias spelling itself (`dominik`) plays its own clips for it —
 * the precedence {@link resolveDriverNameSlug} applies. Design record:
 * `docs/superpowers/specs/2026-11-01-issue-1580-name-alias-map.md`, and for the
 * second map `2026-12-29-issue-2178-one-take-per-driver-name.md`.
 */
import { TAKE_SUFFIX } from "./coverage.js";

/**
 * Alias slug → the canonical slug whose clips it plays. Flat, so an alias
 * names exactly one canonical by construction (a repeated key is a type
 * error in an object literal); one hop, so no canonical is itself a key.
 * Sorted by key. {@link validateDriverNameAliases} holds it to those rules.
 *
 * What belongs here SOUNDS the same: every key is offered in Your Name, so a
 * person with that name must accept the canonical as their own. A name that is
 * only near another one goes in {@link CLOSE_DRIVER_NAMES}.
 */
export const DRIVER_NAME_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  ahmad: "ahmed",
  aiden: "aidan",
  aksel: "axel",
  aleksander: "alexander",
  aleksey: "alexei",
  alexandr: "aleksandr",
  allan: "alan",
  allen: "alan",
  andrey: "andrei",
  aron: "aaron",
  ashleigh: "ashley",
  austen: "austin",
  ayden: "aidan",
  bobbie: "bobby",
  braden: "brayden",
  branden: "brandon",
  braydon: "brayden",
  brenden: "brendan",
  brendon: "brendan",
  bret: "brett",
  brice: "bryce",
  brodie: "brody",
  bryan: "brian",
  calum: "callum",
  caspar: "casper",
  ceejay: "cj",
  charley: "charlie",
  christoffer: "kristoffer",
  christoph: "christophe",
  clarke: "clark",
  claus: "klaus",
  collin: "colin",
  conner: "connor",
  conor: "connor",
  cory: "corey",
  curt: "kurt",
  daren: "darren",
  darrin: "darren",
  daryl: "darryl",
  denis: "dennis",
  derick: "derek",
  derrick: "derek",
  dillon: "dylan",
  dimitri: "dmitri",
  dmitriy: "dmitri",
  dmitry: "dmitri",
  dominick: "dominic",
  dominik: "dominic",
  donny: "donnie",
  dwain: "duane",
  dwayne: "duane",
  eddy: "eddie",
  eliot: "elliot",
  elliott: "elliot",
  erich: "eric",
  erick: "eric",
  erik: "eric",
  fin: "finn",
  finlay: "finley",
  freddie: "freddy",
  fredrick: "frederick",
  garett: "garrett",
  garret: "garrett",
  geoff: "jeff",
  geoffrey: "jeffrey",
  gerry: "jerry",
  glenn: "glen",
  graeme: "graham",
  grahame: "graham",
  gregg: "greg",
  greyson: "grayson",
  iain: "ian",
  ilia: "ilya",
  isaak: "isaac",
  jaiden: "jaden",
  jakob: "jacob",
  jarett: "jarrett",
  jarred: "jared",
  jarrod: "jared",
  jaxon: "jackson",
  jaxson: "jackson",
  jaydan: "jaden",
  jayden: "jaden",
  jayson: "jason",
  jeffery: "jeffrey",
  jeremie: "jeremy",
  jerrod: "jared",
  john: "jon",
  johnathan: "jonathan",
  johnathon: "jonathan",
  johnnie: "johnny",
  jonathon: "jonathan",
  jonny: "johnny",
  jorden: "jordan",
  jordon: "jordan",
  jozef: "josef",
  kaj: "kai",
  kaleb: "caleb",
  kameron: "cameron",
  karl: "carl",
  kasper: "casper",
  kelley: "kelly",
  kody: "cody",
  kolton: "colton",
  kory: "corey",
  kris: "chris",
  kristof: "christophe",
  kristopher: "christopher",
  kurtis: "curtis",
  landen: "landon",
  luka: "luca",
  lukas: "lucas",
  maksim: "maxim",
  marc: "mark",
  markus: "marcus",
  mathew: "matthew",
  matteo: "mateo",
  matthieu: "mathieu",
  mattias: "matthias",
  matz: "mats",
  micheal: "michael",
  mickael: "mikael",
  miroslaw: "miroslav",
  mitchel: "mitchell",
  mohamed: "mohammed",
  mohammad: "mohammed",
  muhammad: "mohammed",
  myles: "miles",
  nathanael: "nathaniel",
  nathen: "nathan",
  neal: "neil",
  nicco: "nico",
  nickolas: "nicholas",
  niclas: "niklas",
  nicolas: "nicholas",
  niko: "nico",
  nikolaj: "nikolai",
  nikolay: "nikolai",
  nils: "niels",
  oskar: "oscar",
  pawel: "pavel",
  philipp: "philip",
  phill: "phil",
  phillip: "philip",
  rafel: "rafael",
  randal: "randall",
  raphael: "rafael",
  read: "reid",
  reed: "reid",
  reese: "reece",
  reilly: "riley",
  remy: "remi",
  reuben: "ruben",
  rhys: "reece",
  rian: "ryan",
  rik: "rick",
  robb: "rob",
  rodger: "roger",
  ronny: "ronnie",
  rudolph: "rudolf",
  russel: "russell",
  rylee: "riley",
  sara: "sarah",
  sasha: "sascha",
  scot: "scott",
  sean: "shawn",
  sergey: "sergei",
  shaun: "shawn",
  shayne: "shane",
  spenser: "spencer",
  stanislaw: "stanislav",
  steffan: "stefan",
  stephan: "stefan",
  stephen: "steven",
  stuart: "stewart",
  tayler: "taylor",
  teemo: "timo",
  terence: "terrence",
  terrance: "terrence",
  tijs: "thijs",
  toni: "tony",
  torsten: "thorsten",
  tristen: "tristan",
  valery: "valeri",
  viktor: "victor",
  vinny: "vinnie",
  wiktor: "victor",
  yegor: "egor",
  yousef: "yusuf",
  youssef: "yusuf",
  yury: "yuri",
  zac: "zach",
  zachery: "zachary",
  zack: "zach",
  zackary: "zachary",
  zackery: "zachary",
  zak: "zach",
});

/**
 * Close name slug → the canonical slug another driver of that name is called
 * by (#2178): Volodymyr as "Vladimir", Tomi as "Tommy". Close enough for
 * somebody else, not for your own name, so nothing here is offered in Your
 * Name and only {@link resolveOtherDriverNameSlug} reads it. The rules are
 * {@link DRIVER_NAME_ALIASES}' own, over the two maps together: no spelling is
 * in both, and no canonical of either is a key of either.
 */
export const CLOSE_DRIVER_NAMES: Readonly<Record<string, string>> = Object.freeze({
  adrien: "adrian",
  andrii: "andrei",
  andriy: "andrei",
  arjen: "arjan",
  artyom: "artem",
  damien: "damian",
  darin: "darren",
  darrell: "darryl",
  devon: "devin",
  dima: "dmitri",
  fabien: "fabian",
  filipe: "felipe",
  frederic: "frederick",
  fredrik: "frederik",
  goncalo: "gonzalo",
  harald: "harold",
  henrik: "hendrik",
  henrique: "enrique",
  jacco: "jaco",
  jerett: "jarrett",
  jessie: "jesse",
  joaquim: "joaquin",
  jonatan: "jonathan",
  kay: "kai",
  kristjan: "kristian",
  louis: "lewis",
  luiz: "luis",
  manoel: "manuel",
  matthaus: "matthias",
  micke: "mike",
  nikola: "nicola",
  oivind: "oivindl",
  oleksandr: "aleksandr",
  olexandr: "aleksandr",
  omer: "omar",
  quinten: "quentin",
  roan: "rowan",
  serhii: "sergei",
  stephane: "stefan",
  svend: "sven",
  thomaz: "tomas",
  tiago: "thiago",
  tomi: "tommy",
  tommi: "tommy",
  valeriy: "valeri",
  vitalii: "vitaly",
  vitaliy: "vitaly",
  volodymyr: "vladimir",
  yuriy: "yuri",
});

/**
 * The groups a driver name is spoken from, so no consumer keeps its own list
 * of them. `names` is the group whose clips decide whether a voice records a
 * name ({@link resolveDriverNameSlug}'s `recorded`), and the only one the
 * first-party voices record since #2178. The other four hold a whole greeting
 * per name; a pack that has them keeps speaking them through the older name
 * vars.
 */
export const DRIVER_NAME_GROUPS = Object.freeze([
  "names",
  "session-start-greeting",
  "race-start-greeting",
  "race-end-greeting",
  "position-overtake-come-on",
] as const);

/** One of {@link DRIVER_NAME_GROUPS}. */
export type DriverNameGroup = (typeof DRIVER_NAME_GROUPS)[number];

/** A name slug: lowercase ASCII letters and digits, optionally joined by single hyphens. */
const NAME_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Why `slug` is not a usable name slug, or `null` when it is. */
function slugProblem(slug: string): string | null {
  if (!NAME_SLUG.test(slug)) {
    return "is not a name slug (lowercase letters and digits, optionally joined by single hyphens)";
  }

  // A stored `-NN` is folded off before the map is read, so a key or a value
  // carrying one could never be looked up or would name a take, not a name.
  if (TAKE_SUFFIX.test(slug)) return "ends in a take suffix (-NN), which is folded off before the map is read";

  return null;
}

/**
 * Every problem with an alias map, one per broken entry, each
 * `<alias>: <message>`; an empty list means the map is usable. The rules:
 * both sides are name slugs that do not end in a take suffix; an alias is
 * not its own canonical; no canonical is also a key (resolution is one hop,
 * so a chain is a second hop nobody follows); and no alias is another
 * entry's canonical (the same rule from the other side, so the message
 * names the entry that breaks it). An entry breaking several rules is
 * reported by the first, in that order.
 */
export function validateDriverNameAliases(map: Readonly<Record<string, string>>): string[] {
  const problems: string[] = [];
  const entries = Object.entries(map);
  const canonicals = new Map<string, string[]>();

  for (const [alias, canonical] of entries) {
    if (alias === canonical) continue;

    const aliasesOf = canonicals.get(canonical) ?? [];

    aliasesOf.push(alias);
    canonicals.set(canonical, aliasesOf);
  }

  for (const [alias, canonical] of entries) {
    const aliasSlug = slugProblem(alias);

    if (aliasSlug !== null) {
      problems.push(`${alias}: the alias ${aliasSlug}`);
      continue;
    }

    const canonicalSlug = slugProblem(canonical);

    if (canonicalSlug !== null) {
      problems.push(`${alias}: the canonical "${canonical}" ${canonicalSlug}`);
      continue;
    }

    if (alias === canonical) {
      problems.push(`${alias}: an alias cannot be its own canonical`);
      continue;
    }

    if (Object.hasOwn(map, canonical)) {
      problems.push(
        `${alias}: its canonical "${canonical}" is itself an alias (of "${map[canonical]}"); resolution is one hop, so name the final canonical`,
      );
      continue;
    }

    const aliasedBy = canonicals.get(alias);

    if (aliasedBy !== undefined) {
      problems.push(
        `${alias}: is the canonical of ${aliasedBy.map((a) => `"${a}"`).join(", ")}, so it cannot be an alias`,
      );
    }
  }

  return problems;
}

/**
 * The slug whose clips speak `spelling` in a voice that records the names in
 * `recorded` — that voice's OWN take-folded `names/` bases, never the union
 * across installed voices: `spelling` itself when the voice records it (a
 * pack that records an alias spelling plays its own clips), else the alias's
 * canonical when the voice records that, else `null` (the voice has neither,
 * and the caller plays the spelling unchanged, today's behaviour for a name
 * a voice lacks). The `names/` group decides for every line, so one name is
 * always spoken from one clip set.
 */
export function resolveDriverNameSlug(
  spelling: string,
  recorded: ReadonlySet<string>,
  aliases: Readonly<Record<string, string>> = DRIVER_NAME_ALIASES,
): string | null {
  if (recorded.has(spelling)) return spelling;

  // `hasOwn`, not a lookup: `constructor` is a well-formed name slug.
  if (!Object.hasOwn(aliases, spelling)) return null;

  const canonical = aliases[spelling];

  return recorded.has(canonical) ? canonical : null;
}

/**
 * The slug whose clips name ANOTHER driver (#2178): the driver's own spelling
 * or the name it sounds the same as ({@link resolveDriverNameSlug}), else the
 * close one from {@link CLOSE_DRIVER_NAMES}, each only when the voice records
 * it; `null` when it records none. Never for the driver iRaceDeck talks to,
 * whose name is the one they picked.
 */
export function resolveOtherDriverNameSlug(
  spelling: string,
  recorded: ReadonlySet<string>,
  aliases: Readonly<Record<string, string>> = DRIVER_NAME_ALIASES,
  closeNames: Readonly<Record<string, string>> = CLOSE_DRIVER_NAMES,
): string | null {
  return resolveDriverNameSlug(spelling, recorded, aliases) ?? resolveDriverNameSlug(spelling, recorded, closeNames);
}
