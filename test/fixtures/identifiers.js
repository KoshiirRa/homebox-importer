// Shared identifier cases. `isbn` is the validated ISBN, `key` its ISBN-13
// comparison key, and `lookup` the route chosen by the shared barcode parser.
export const IDENTIFIER_CASES = [
  { input: "978-0-306-40615-7", isbn: "9780306406157", key: "9780306406157", lookup: "book" },
  { input: "0 306 40615 2", isbn: "0306406152", key: "9780306406157", lookup: "book" },
  { input: "0-8044-2957-x", isbn: "080442957X", key: "9780804429573", lookup: "book" },
  { input: "9791032305690", isbn: "9791032305690", key: "9791032305690", lookup: "book" },
  { input: "9780306406158", isbn: "", key: "", lookup: null },
  { input: "4006381333931", isbn: "", key: "", lookup: "media" },
  { input: "978030640612", isbn: "", key: "", lookup: "media" },
  { input: "SN-03064-06152", isbn: "", key: "", lookup: null },
  { input: "", isbn: "", key: "", lookup: null }
];
