export {
  type ExpressionValue,
  MAX_EXPRESSION_LENGTH,
  type VariableLookup,
  type VariableLookupResult,
} from "./expression-evaluator.js";
export {
  EMPTY_TEMPLATE_CONTEXT,
  type TemplateContext,
  templateContextFromMaps,
  type TemplateLookup,
  type TemplateValue,
} from "./template-context.js";
export { resolveTemplate } from "./template-resolver.js";
