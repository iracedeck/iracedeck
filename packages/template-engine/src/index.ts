export {
  type ExpressionValue,
  MAX_EXPRESSION_LENGTH,
  type VariableLookup,
  type VariableLookupResult,
} from "./expression-evaluator.js";
export { formatScalarLeaf, type LeafEntry, walkingNamespace, type WalkOptions } from "./leaf.js";
export {
  combineTemplateContexts,
  EMPTY_TEMPLATE_CONTEXT,
  isTemplateNamespaceName,
  namespacedContext,
  type TemplateContext,
  templateContextFromMaps,
  type TemplateLookup,
  type TemplateSource,
  type TemplateValue,
} from "./template-context.js";
export { resolveTemplate } from "./template-resolver.js";
