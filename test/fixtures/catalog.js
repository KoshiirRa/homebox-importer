// Shared mocked catalog data for the ISBN lookup, cover lookup, and RPG
// enrichment workflows. Every record is invented test data.

export const SCANNED_ISBN10 = "0306406152";
export const SCANNED_ISBN13 = "9780306406157";
export const OTHER_EDITION_ISBN = "9789190079249";

export const BOOK_TITLE = "Call of Cthulhu Keeper Rulebook";

export const googleVolume = {
  id: "google-fixture",
  volumeInfo: {
    title: BOOK_TITLE,
    subtitle: "7th Edition",
    authors: ["Test Author"],
    publisher: "Test Press",
    publishedDate: "2014",
    description: "A fixture description for a tabletop roleplaying rulebook.",
    industryIdentifiers: [
      { type: "ISBN_13", identifier: SCANNED_ISBN13 },
      { type: "ISBN_10", identifier: SCANNED_ISBN10 }
    ],
    imageLinks: { thumbnail: "http://books.google.test/cover.jpg" }
  }
};

// The work lists another edition first; the scanned edition must still win.
export const openLibraryDoc = {
  key: "/works/OL1W",
  title: BOOK_TITLE,
  author_name: ["Test Author"],
  publisher: ["Work Publisher"],
  first_publish_year: 1981,
  cover_i: 42,
  isbn: [OTHER_EDITION_ISBN, SCANNED_ISBN13]
};

export const openLibraryEdition = {
  key: "/books/OL1M",
  title: BOOK_TITLE,
  subtitle: "7th Edition",
  publishers: ["Edition Publisher"],
  publish_date: "2014",
  covers: [7],
  isbn_10: [SCANNED_ISBN10]
};

export const openLibraryBook = {
  key: "/books/OL1M",
  title: BOOK_TITLE,
  authors: [{ name: "Test Author" }, {}],
  publishers: [{ name: "Edition Publisher" }],
  publish_date: "2014",
  cover: { medium: "http://covers.openlibrary.test/7-M.jpg" }
};

// Routes every book-provider request to the fixtures above.
export function catalogFetch({ google = [googleVolume], docs = [openLibraryDoc], ocr = `${BOOK_TITLE}\nby Test Author`, requests = [] } = {}) {
  return async (address, options = {}) => {
    const url = new URL(address);
    requests.push({ url, options });
    if (url.hostname === "vision.googleapis.com") {
      return Response.json({ responses: [{ fullTextAnnotation: { text: ocr } }] });
    }
    if (url.hostname === "www.googleapis.com") return Response.json({ items: google });
    if (url.hostname === "openlibrary.org") {
      if (url.pathname === "/api/books") return Response.json({});
      if (url.pathname === "/search.json") return Response.json({ docs });
      if (url.pathname.startsWith("/isbn/")) return Response.json(openLibraryEdition);
    }
    throw new Error(`Unexpected request: ${url}`);
  };
}
