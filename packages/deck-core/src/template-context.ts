/**
 * The one context every template on a key reads (#1736): the sim's namespaces
 * and the deck layer's own, combined.
 *
 * With no sim connected the sim's namespaces answer nothing and the deck's
 * still do. Each namespace is isolated: one that throws reads as absent, is
 * reported through an error boundary, and leaves the rest of the template as
 * it is.
 */
import type { SimState } from "@iracedeck/sim-contract";
import {
  combineTemplateContexts,
  namespacedContext,
  resolveTemplate,
  type TemplateContext,
} from "@iracedeck/template-engine";

import { IRD_NAMESPACE, irdTemplateContext, withinIrd } from "./ird-namespace.js";
import { getSimConnection, TEMPLATE_NAMESPACE_ID_PREFIX, templateBoundary } from "./sim-connection.js";
import {
  type DeckTemplateNamespace,
  deckTemplateNamespaces,
  simTemplateNamespaces,
} from "./template-namespace-registry.js";

/** The error-boundary id of the sim's context as a whole. */
const SIM_CONTEXT_ID = "simTemplateContext";

/** `read()`, or `absent` when it throws, reported under `id`. */
function guarded<T>(id: string, absent: T, read: () => T): T {
  let value = absent;

  templateBoundary().call(id, () => {
    value = read();
  });

  return value;
}

/** `context`, each lookup guarded under the id `idOf` gives its path. */
function isolated(context: TemplateContext, idOf: (path: string) => string): TemplateContext {
  return {
    display: (path) => guarded(idOf(path), undefined, () => context.display(path)),
    raw: (path) => guarded(idOf(path), { found: false }, () => context.raw(path)),
  };
}

/** The sim's own context, or null when it has none or fails to give one. */
function readSimContext(): TemplateContext | null {
  return guarded(SIM_CONTEXT_ID, null, () => getSimConnection().templateContext());
}

function simNamespaceId(path: string): string {
  return TEMPLATE_NAMESPACE_ID_PREFIX + path.slice(0, path.indexOf("."));
}

/** The deck's own namespaces as one context over full paths. */
function deckContext(
  namespaces: ReadonlyMap<string, DeckTemplateNamespace>,
  onRead?: (namespace: DeckTemplateNamespace) => void,
): TemplateContext {
  return namespacedContext((typed) => {
    // The combined context only routes a name here that one of these matches.
    const name = namespaces.has(typed)
      ? typed
      : [...namespaces.keys()].find((candidate) => candidate.toLowerCase() === typed.toLowerCase());
    const namespace = name === undefined ? undefined : namespaces.get(name);

    if (!namespace) return undefined;

    onRead?.(namespace);

    return isolated(namespace.context, () => TEMPLATE_NAMESPACE_ID_PREFIX + name);
  });
}

function compose(
  simContext: () => TemplateContext | null,
  onDeckRead?: (namespace: DeckTemplateNamespace) => void,
): TemplateContext {
  const deck = deckTemplateNamespaces();

  return combineTemplateContexts([
    {
      namespaces: simTemplateNamespaces(),
      context: () => {
        const context = simContext();

        return context && isolated(context, simNamespaceId);
      },
    },
    {
      namespaces: new Set(deck.keys()),
      anyCase: new Set([...deck].filter(([, namespace]) => namespace.anyCase).map(([name]) => name)),
      context: () => deckContext(deck, onDeckRead),
    },
  ]);
}

/**
 * The combined context for one resolution. Never null and never throws; the
 * sim is asked for its context only when a path of the sim's is read. Build one
 * per resolution and hold none across ticks.
 *
 * @param simContext - The sim's part, for a caller that builds its own: the
 *   text Chat and Race Admin send is resolved against a context built at the
 *   press. Defaults to the connection's own, as of its latest tick.
 */
export function getTemplateContext(simContext?: TemplateContext): TemplateContext {
  return compose(simContext ? () => simContext : readSimContext);
}

/** A key's own text with its templates filled in. */
export interface ResolvedText {
  readonly text: string;
  /**
   * `false` when there was nowhere to read values from: the sim has no state
   * and no context, and no lookup reached a namespace of the deck's that lives
   * without the sim. What is left of the text then says nothing.
   */
  readonly hasSource: boolean;
}

/** {@link ResolvedText}, and what tells a view when to resolve it again. */
export interface ViewText extends ResolvedText {
  /** Whether it can change with `ird` the same: it read another name. */
  readonly followsTemplates: boolean;
}

/**
 * Resolves the text of a key drawn from a view. `ird` names in it are read
 * from `ird`, so a view's reading copy notes them like its own reads, and a
 * text with no other name needs no template refresh.
 *
 * Never throws: nothing below is known to; if it does, the text stays as typed.
 */
export function resolveViewText(text: string, ird: SimState | null): ViewText {
  let hasSource = ird !== null;
  let simContext: TemplateContext | null | undefined;
  const simContextOnce = () => (simContext === undefined ? (simContext = readSimContext()) : simContext);
  let readOther = false;

  const neutral = isolated(
    irdTemplateContext(() => ird),
    () => TEMPLATE_NAMESPACE_ID_PREFIX + IRD_NAMESPACE,
  );
  const others = compose(simContextOnce, (namespace) => {
    if (!namespace.fedBySim) hasSource = true;
  });
  const route = (path: string): { context: TemplateContext; path: string } => {
    const within = withinIrd(path);

    if (within === undefined) {
      readOther = true;

      return { context: others, path };
    }

    return { context: neutral, path: within };
  };
  let resolved = text;

  try {
    resolved = resolveTemplate(text, {
      display: (typed) => {
        const { context, path } = route(typed);

        return context.display(path);
      },
      raw: (typed) => {
        const { context, path } = route(typed);

        return context.raw(path);
      },
    });
  } catch {
    readOther = true;
  }

  return {
    text: resolved,
    hasSource: hasSource || simContextOnce() !== null,
    followsTemplates: readOther,
  };
}
