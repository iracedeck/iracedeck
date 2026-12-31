/**
 * What a mode's commands (#714) look like in `data/action-comms.json`: joined
 * with one sim's table of routes, in the shape the settings page and the docs
 * already read (#612).
 */
import {
  type ActionCommMap,
  type CommDescriptor,
  keybind,
  keybindAnyKeys,
  keybindBy,
  keybindFixed,
  keybindKeys,
  type ModeNeeds,
} from "@iracedeck/deck-core";
import type { ModeCommands, SimIntent, SimRouteTable } from "@iracedeck/sim-contract";

function intentsOf(commands: ModeCommands): readonly SimIntent[] {
  switch (commands.kind) {
    case "one":
      return [commands.intent];
    case "all":
    case "any":
      return commands.intents;
    case "by-setting":
      return Object.values(commands.intents);
  }
}

/** The binding a sim stores `intent` under; only asked of an intent it routes to one. */
function bindingOf(intent: SimIntent, routes: SimRouteTable): string {
  const route = routes[intent];

  if (route.method !== "binding") throw new Error(`"${intent}" has no binding`);

  return route.binding;
}

function describeBindings(commands: ModeCommands, routes: SimRouteTable): CommDescriptor {
  switch (commands.kind) {
    case "one":
      return keybind(bindingOf(commands.intent, routes));
    case "all":
      return keybindKeys(commands.intents.map((intent) => bindingOf(intent, routes)));
    case "any":
      return keybindAnyKeys(commands.intents.map((intent) => bindingOf(intent, routes)));
    case "by-setting":
      return keybindBy(
        commands.setting,
        Object.fromEntries(
          Object.entries(commands.intents).map(([value, intent]) => [value, bindingOf(intent, routes)]),
        ),
      );
  }
}

/**
 * How the sim carries out one mode; `null` for one it can't.
 *
 * @throws Error when the mode's intents don't all go the same way, which the
 *   file has no shape for
 */
export function describeCommands(commands: ModeCommands, routes: SimRouteTable): CommDescriptor | null {
  const [method, ...others] = new Set(intentsOf(commands).map((intent) => routes[intent].method));

  if (method === undefined || others.length > 0) {
    throw new Error(`A mode's commands must all go one way, got: ${[method, ...others].join(", ")}`);
  }

  switch (method) {
    case "none":
      return null;
    case "binding":
      return describeBindings(commands, routes);
    case "fixed-key":
      return keybindFixed();
    case "api":
    case "chat":
      return { method };
  }
}

/** Every mode of an action, one the sim can't carry out left out and one with a descriptor of its own as it is. */
export function describeModes(modes: Readonly<Record<string, ModeNeeds>>, routes: SimRouteTable): ActionCommMap {
  return Object.fromEntries(
    Object.entries(modes).flatMap(([mode, needs]) => {
      const descriptor = "method" in needs ? needs : describeCommands(needs, routes);

      return descriptor ? [[mode, descriptor]] : [];
    }),
  );
}
