// Shared title tokenization and similarity metrics. Each workflow keeps its own
// thresholds and ranking; only the word handling and the arithmetic live here.

// Words that do not distinguish one tabletop or catalog title from another.
export const TITLE_STOP_WORDS = new Set([
  "a", "an", "and", "book", "edition", "for", "game", "of", "roleplaying", "the"
]);

// Folds accents (é -> e) before splitting, so "Pokémon" and "Pokemon" share a token.
export function similarityTokens(value, { minLength = 3, stopWords = null } = {}) {
  return new Set(String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word.length >= minLength && !stopWords?.has(word)));
}

function sharedCount(left, right) {
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared;
}

// Share of the query's words that the candidate contains (0..1).
export function queryCoverage(query, candidate, options) {
  const expected = similarityTokens(query, options);
  if (!expected.size) return 0;
  return sharedCount(expected, similarityTokens(candidate, options)) / expected.size;
}

// Shared words relative to the smaller side (0..1). Used for author and publisher agreement.
export function tokenOverlap(left, right, options) {
  const a = similarityTokens(left, options);
  const b = similarityTokens(right, options);
  return a.size && b.size ? sharedCount(a, b) / Math.min(a.size, b.size) : 0;
}

// Dice similarity weighted towards whole-title agreement (0..1). A single-word
// query only matches a single-word title, so a generic word cannot match a long title.
export function titleSimilarity(query, candidate, options) {
  const expected = similarityTokens(query, options);
  const actual = similarityTokens(candidate, options);
  if (!expected.size || !actual.size) return 0;
  const shared = sharedCount(expected, actual);
  if (expected.size === 1) return shared === 1 && actual.size === 1 ? 1 : 0;
  const expectedCoverage = shared / expected.size;
  const dice = (2 * shared) / (expected.size + actual.size);
  return dice * .85 + expectedCoverage * .15;
}
