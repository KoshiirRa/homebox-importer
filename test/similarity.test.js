import assert from "node:assert/strict";
import test from "node:test";
import { queryCoverage, similarityTokens, titleSimilarity, TITLE_STOP_WORDS, tokenOverlap } from "../src/similarity.js";

test("tokenizes titles with accent folding, a minimum length, and optional stop words", () => {
  assert.deepEqual([...similarityTokens("Pokémon: The Résumé of M-RNA")], ["pokemon", "the", "resume", "rna"]);
  assert.deepEqual([...similarityTokens("D&D 5e Player's Handbook", { minLength: 2 })], ["5e", "player", "handbook"]);
  assert.deepEqual([...similarityTokens("The Book of Edition Game", { minLength: 2, stopWords: TITLE_STOP_WORDS })], []);
  assert.equal(similarityTokens(null).size, 0);
});

test("title similarity matches accented and unaccented titles", () => {
  assert.equal(titleSimilarity("Pokémon Adventures", "Pokemon Adventures"), 1);
  assert.equal(titleSimilarity("", "Anything"), 0);
  assert.equal(titleSimilarity("Multiplicity", "Multiplicity"), 1);
  assert.equal(titleSimilarity("Multiplicity", "Multiplicity of Infection"), 0);
});

test("query coverage measures how much of the query a candidate contains", () => {
  const options = { minLength: 2, stopWords: TITLE_STOP_WORDS };
  assert.equal(queryCoverage("Species Sourcebook", "Star Trek Adventures: Species Sourcebook", options), 1);
  assert.equal(queryCoverage("Species Sourcebook", "Sciences Division", options), 0);
  assert.equal(queryCoverage("the of", "anything", options), 0);
});

test("token overlap compares against the smaller side", () => {
  assert.equal(tokenOverlap("Rob Boyle", "Rob Boyle and Talia Dean"), 1);
  assert.equal(tokenOverlap("Posthuman Studios", "Monte Cook Games"), 0);
  assert.equal(tokenOverlap("", "Anyone"), 0);
});
