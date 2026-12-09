import { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";

/**
 * One allow-listed property. A bare string allows any value; a tuple narrows the
 * value to the listed literals or to values matching a regular expression
 * (`["className", /^hljs-/]`), which is how `rehype-sanitize` keeps highlight
 * class names while dropping everything else.
 */
type PropertyDefinition = NonNullable<NonNullable<SanitizeSchema["attributes"]>[string]>[number];

const CODE_LANGUAGE_CLASS: PropertyDefinition = ["className", /^language-/, "hljs"];
const HLJS_TOKEN_CLASS: PropertyDefinition = ["className", /^hljs-/];

/**
 * GitHub-style sanitize schema extended with the presentation-only attributes a
 * README needs: centered badges (`align`, `width`, `height`), heading anchors
 * (`id`, injected later by `rehype-slug`), syntax-highlight class names, and the
 * checkbox inputs GFM task lists produce. `script`, event handlers and dangerous
 * URI schemes stay blocked by the defaults.
 */
export const markdownSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] ?? []), "align"],
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    p: [...(defaultSchema.attributes?.p ?? []), "align"],
    h1: [...(defaultSchema.attributes?.h1 ?? []), "align", "id"],
    h2: [...(defaultSchema.attributes?.h2 ?? []), "align", "id"],
    h3: [...(defaultSchema.attributes?.h3 ?? []), "align", "id"],
    h4: [...(defaultSchema.attributes?.h4 ?? []), "align", "id"],
    h5: [...(defaultSchema.attributes?.h5 ?? []), "align", "id"],
    h6: [...(defaultSchema.attributes?.h6 ?? []), "align", "id"],
    img: [...(defaultSchema.attributes?.img ?? []), "width", "height", "align"],
    code: [...(defaultSchema.attributes?.code ?? []), CODE_LANGUAGE_CLASS],
    span: [...(defaultSchema.attributes?.span ?? []), HLJS_TOKEN_CLASS],
    input: [...(defaultSchema.attributes?.input ?? []), "type", "checked", "disabled"],
  },
  protocols: {
    ...defaultSchema.protocols,
    // `data:` stays scoped to `img`/`src`, so a `data:text/html` payload has no
    // path to a link, an iframe, or an inline script; the renderer additionally
    // restricts `src` to base64 raster image types (`DATA_IMAGE_URL`), which
    // keeps `data:image/svg+xml` out because SVG can carry script.
    src: [...(defaultSchema.protocols?.src ?? []), "data"],
  },
};
