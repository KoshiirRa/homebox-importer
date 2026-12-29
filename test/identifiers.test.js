import assert from "node:assert/strict";
import test from "node:test";
import { parseLookupIdentifier } from "../src/barcode.js";
import { isbn13Key, isValidIsbn, validatedIsbn } from "../src/isbn.js";
import { enrichRpgBooks } from "../src/rpg-enrichment.js";
import { IDENTIFIER_CASES } from "./fixtures/identifiers.js";

test("the shared ISBN helpers and lookup parser agree on every identifier case", () => {
  for (const { input, isbn, key, lookup } of IDENTIFIER_CASES) {
    assert.equal(validatedIsbn(input), isbn, input);
    assert.equal(isValidIsbn(input), Boolean(isbn), input);
    assert.equal(isbn13Key(input), key, input);
    const parsed = parseLookupIdentifier(input);
    assert.equal(parsed?.kind ?? null, lookup, input);
    if (lookup === "book") assert.equal(parsed.identifier, key, input);
  }
});

test("RPG enrichment looks up exactly the ISBNs the shared parser validates", async () => {
  for (const { input, isbn } of IDENTIFIER_CASES) {
    const item = {
      id: "item-1", name: "Roleplaying Book", archived: false, parent: { id: "shelf-1", name: "Shelf" },
      tags: [{ id: "tag-1", name: "Tabletop RPG" }],
      fields: [
        { name: "Media Type", type: "text", textValue: "Book" },
        { name: "ISBN", type: "text", textValue: input }
      ]
    };
    const calls = [];
    await enrichRpgBooks({
      homebox: {
        allEntities: async () => [{ id: item.id, name: item.name, archived: false }],
        entityPaths: async () => new Map([[item.id, "Shelf"]]),
        customFieldNames: async () => [],
        entity: async () => structuredClone(item),
        updateEntity: async () => assert.fail("dry run must not write")
      },
      lookupIsbn: async value => { calls.push(value); return []; },
      retryOptions: { baseDelayMs: 0 }
    });
    assert.deepEqual(calls, isbn ? [isbn] : [], input);
  }
});
