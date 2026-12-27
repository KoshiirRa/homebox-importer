import test from "node:test";
import assert from "node:assert/strict";
import { expandUpcE, isValidGtin, normalizeBarcode, parseLookupIdentifier, parseRetailBarcode } from "../src/barcode.js";
import { isValidIsbn, normalizeIsbn } from "../src/isbn.js";

test("parses ISBN-10 (including X check digits) and ISBN-13 with explicit separator rules", () => {
  assert.equal(normalizeIsbn("0-8044-2957-x"), "080442957X");
  assert.equal(isValidIsbn("0-8044-2957-X"), true);
  assert.equal(isValidIsbn("0 8044 2957 x"), true);
  assert.equal(isValidIsbn("978-0-306-40615-7"), true);
  assert.equal(isValidIsbn("9798986753447"), true);

  // Non-978/979 EAN-13 must not be treated as an ISBN.
  assert.equal(isValidIsbn("4006381333931"), false);

  // Arbitrary noisy strings must not pass normalization or validation.
  for (const noisy of [
    "Order #978-0-306-40615-7",
    "foo 0-8044-2957-X bar",
    "ISBN: 978-0-306-40615-7",
    "-978-0-306-40615-7",
    "978-0-306-40615-7-",
    "0804X29570",
    "9780306406157!"
  ]) {
    assert.equal(normalizeIsbn(noisy), "", `expected empty normalized ISBN for ${noisy}`);
    assert.equal(isValidIsbn(noisy), false, `expected invalid ISBN for ${noisy}`);
    assert.equal(parseLookupIdentifier(noisy), null, `expected null parse for ${noisy}`);
  }

  assert.deepEqual(parseLookupIdentifier("0-8044-2957-X"), {
    kind: "book",
    identifier: "9780804429573",
    input: "080442957X"
  });
  assert.deepEqual(parseLookupIdentifier("0-306-40615-2"), {
    kind: "book",
    identifier: "9780306406157",
    input: "0306406152"
  });
  assert.deepEqual(parseLookupIdentifier("978-0-306-40615-7"), {
    kind: "book",
    identifier: "9780306406157",
    input: "9780306406157"
  });
});

test("expands UPC-E codes to UPC-A and respects scanner format", () => {
  // All four GS1 UPC-E expansion patterns + number system 0 and 1.
  assert.equal(expandUpcE("04252614"), "042100005264"); // d6 in 0..2
  assert.equal(expandUpcE("01234531"), "012300000451"); // d6 === 3
  assert.equal(expandUpcE("01234543"), "012340000053"); // d6 === 4
  assert.equal(expandUpcE("01234565"), "012345000065"); // d6 in 5..9
  assert.equal(expandUpcE("11234562"), "112345000062"); // number system 1
  assert.equal(expandUpcE("04252619"), ""); // invalid check digit
  assert.equal(expandUpcE("24252614"), ""); // invalid number system

  assert.equal(isValidGtin("04252614"), false);
  assert.deepEqual(parseLookupIdentifier("04252614"), {
    kind: "media",
    identifier: "042100005264",
    input: "042100005264"
  });

  // 01200003 satisfies both EAN-8 and UPC-E checksums; scanner format disambiguates.
  assert.equal(parseRetailBarcode("01200003"), "01200003");
  assert.equal(parseRetailBarcode("01200003", { format: "EAN_8" }), "01200003");
  assert.equal(parseRetailBarcode("01200003", { format: "UPC_E" }), "012000000003");
  assert.equal(parseRetailBarcode("01200003", { format: 15 }), "012000000003");
  assert.equal(parseRetailBarcode("04252614", { format: "EAN_8" }), "");
});

test("routes 12-digit 978-prefix UPCs and non-book EAN-13s as retail media and rejects noisy strings", () => {
  assert.deepEqual(parseLookupIdentifier("978123456786"), {
    kind: "media",
    identifier: "978123456786",
    input: "978123456786"
  });
  assert.deepEqual(parseLookupIdentifier("4006381333931"), {
    kind: "media",
    identifier: "4006381333931",
    input: "4006381333931"
  });

  for (const noisy of [
    "item 012345678905",
    "UPC: 012345678905",
    "012345678905!",
    "-012345678905",
    "012345678905-",
    "box #978123456786"
  ]) {
    assert.equal(normalizeBarcode(noisy), "", `expected empty normalized barcode for ${noisy}`);
    assert.equal(parseLookupIdentifier(noisy), null, `expected null parse for ${noisy}`);
  }
});
