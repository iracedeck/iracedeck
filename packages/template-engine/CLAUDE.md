# @iracedeck/template-engine

Resolves the `{{variable}}` and `{{= expression }}` templates a user types into a title, a Telemetry Display or a chat message. Zero dependencies, and it knows no sim and no namespace: `iracing-sdk` builds iRacing's variables on it, and `deck-core` combines them with its own (#1736). The user-facing syntax is the website's `template-variables.md`.

## What it holds

- `template-resolver.ts` — `resolveTemplate(text, context)`. A variable that isn't there renders empty, an expression over one renders empty, and an expression with a syntax error stays as typed so the user sees it.
- `expression-evaluator.ts` — the expression language, over raw values rather than the formatted ones a placeholder shows (#192).
- `template-context.ts` — `TemplateContext`, a lookup by full path (`display` for placeholders, `raw` for expressions); `EMPTY_TEMPLATE_CONTEXT`; and the two ways to build one from parts: `namespacedContext` routes on the first segment, `combineTemplateContexts` joins sources that each name their namespaces.
- `leaf.ts` — `formatScalarLeaf`, how a plain value is shown, and `walkingNamespace`, a namespace over a live object.

## Rules

- **A context is lazy (#1339).** It answers the paths a template asks for and builds nothing else. Building every variable for each tick was most of the plugin's allocation.
- **Own keys only.** `{{constructor.name}}` and the like are absent, never inherited.
- **It catches nothing.** A throw from a source reaches the caller, and isolating it is the caller's policy: `deck-core`'s `template-context.ts` does it for every display.
- **Two sources may not name the same namespace.** `combineTemplateContexts` throws, so there is no precedence to remember.
- **Nothing about a sim goes here**: no variable name, no unit, no special case for a field. A sim's own formatting is passed in (`formatLeaf`, `skipKey`).
- A change that alters what a template shows breaks `deck-iracing`'s `template-golden.test.ts`. Its expected file is never regenerated.
