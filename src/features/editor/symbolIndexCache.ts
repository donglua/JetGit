import { DefinitionQueryCache } from "../../utils/definitionCache";

/**
 * One cache for the whole window.
 *
 * Every editor tab (and each side of a diff) creates its own go-to-definition
 * extension, but they all describe the same repository and therefore the same
 * index. Sharing one instance means a symbol peeked at in one tab is already
 * cached when the user clicks it in another.
 *
 * Backend index updates invalidate it wholesale; see `invalidateDefinitionCache`.
 */
export const definitionCache = new DefinitionQueryCache(256, 8_000);

/** Drops every cached answer; called when the backend index reports a change. */
export function invalidateDefinitionCache(): void {
  definitionCache.clear();
}
