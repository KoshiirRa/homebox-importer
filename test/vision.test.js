import test from "node:test";
import assert from "node:assert/strict";
import { titleSimilarity } from "../src/similarity.js";
import { buildCoverQueries, extractOcr, lookupBookCover, scoreCoverCandidate } from "../src/vision.js";

test("extracts structured OCR words, confidence, and bounding boxes", () => {
  const box = { vertices: [{ x: 1, y: 2 }] };
  const ocr = extractOcr({ fullTextAnnotation: { text: "The Book\nBy Jane Doe", pages: [{ blocks: [{ paragraphs: [{ confidence: .91, boundingBox: box, words: [{ confidence: .9, symbols: [{ text: "The" }] }, { symbols: [{ text: "Book" }] }] }] }] }] } });
  assert.equal(ocr.lines[0].text, "The Book");
  assert.equal(ocr.lines[0].confidence, .91);
  assert.deepEqual(ocr.lines[0].boundingBox, box);
  assert.equal(ocr.lines[0].words[0].text, "The");
});

test("builds a bounded title and author query set", () => {
  const queries = buildCoverQueries(extractOcr({ fullTextAnnotation: { text: "Distinctive Book Title\nBy Jane Doe\nA Novel\nPublisher Mark" } }));
  assert.ok(queries.length <= 3);
  assert.equal(queries[0].title, "Distinctive Book Title");
  assert.equal(queries[0].author, "Jane Doe");
});

test("treats edition and publisher lines as context and joins split title fragments", () => {
  const queries = buildCoverQueries(extractOcr({ fullTextAnnotation: {
    text: "ECLIPSE PHASE SECOND EDITION\nMultiplicity\n& Synthesis\nAN ECLIPSE PHASE SOURCEBOOK\nPOSTHUMAN STUDIOS"
  } }));
  assert.equal(queries[0].title, "Multiplicity & Synthesis");
  assert.equal(queries.some(query => /edition|sourcebook|studios/i.test(query.title)), false);
});

test("scores exact ISBNs above OCR-only candidates and penalizes conflicts", () => {
  const query = { title: "Distinctive Book Title", author: "Jane Doe" };
  const base = { title: "Distinctive Book Title", subtitle: "", authors: ["Jane Doe"] };
  const exact = scoreCoverCandidate({ ...base, isbn: "9789190079249" }, query, "9789190079249");
  const ocrOnly = scoreCoverCandidate({ ...base, isbn: "" }, query, "9789190079249");
  const conflict = scoreCoverCandidate({ ...base, isbn: "9780306406157" }, query, "9789190079249");
  assert.ok(exact > ocrOnly);
  assert.ok(ocrOnly > conflict);
});

test("title similarity rejects long academic titles sharing only generic OCR words", () => {
  assert.ok(titleSimilarity("Multiplicity & Synthesis", "Eclipse Phase: Multiplicity & Synthesis") >= .7);
  assert.ok(titleSimilarity("Multiplicity & Synthesis", "Oxo Synthesis in an Isothermal Gas-liquid CSTR: Steady-state Multiplicity and Stability") < .7);
  assert.equal(titleSimilarity("Multiplicity", "Effect of Multiplicity of Infection on M-RNA Synthesis"), 0);
});

test("rejects the live Multiplicity and Synthesis academic false positives", async () => {
  const academicItems = [
    "Oxo Synthesis in an Isothermal Gas-liquid CSTR: Steady-state Multiplicity and Stability",
    "Effect of Multiplicity of Infection on M-RNA Synthesis in Escherichia Coli Cells Infected by Bacteriophage Lambda",
    "The Negative Effect of Multiplicity of Infection on the Synthesis of Endolysin in Bacteriophage [lambda]-Infected Escherichia Coli Cells",
    "Synthesis of the Feynman-Y Neutron Multiplicity Metric Using Deterministic Transport"
  ].map((title, index) => ({ id: `academic-${index}`, volumeInfo: { title, authors: ["Research Author"], publishedDate: "1980" } }));
  const fakeFetch = async url => {
    const requestUrl = String(url);
    if (requestUrl.includes("vision.googleapis.com")) {
      return Response.json({ responses: [{ fullTextAnnotation: { text: "ECLIPSE PHASE SECOND EDITION\nMultiplicity & Synthesis\nAN ECLIPSE PHASE SOURCEBOOK\nPOSTHUMAN STUDIOS" } }] });
    }
    if (requestUrl.includes("googleapis.com/books")) return Response.json({ items: academicItems });
    if (requestUrl.includes("openlibrary.org")) return Response.json({ docs: [] });
    throw new Error(`Unexpected request: ${url}`);
  };

  await assert.rejects(
    () => lookupBookCover("data:image/jpeg;base64,aGVsbG8=", "", fakeFetch, { apiKey: "vision-key" }),
    error => error.code === "cover_no_match" && error.details?.draft?.title === "Multiplicity & Synthesis"
  );
});

test("recognizes cover text and returns reviewable catalog candidates", async () => {
  const requests = [];
  const fakeFetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("vision.googleapis.com")) {
      return Response.json({ responses: [{ fullTextAnnotation: { text: "Example Book\nTest Author" } }] });
    }
    if (String(url).includes("googleapis.com/books")) {
      return Response.json({ items: [{ id: "google-1", volumeInfo: {
        title: "Example Book", authors: ["Test Author"], publisher: "Test Press",
        industryIdentifiers: [{ type: "ISBN_13", identifier: "9789190079249" }]
      } }] });
    }
    return Response.json({ docs: [] });
  };

  const result = await lookupBookCover(
    "data:image/jpeg;base64,aGVsbG8=",
    "9789190079249",
    fakeFetch,
    { apiKey: "test-vision-key", googleBooksApiKey: "test-google-books-key" }
  );

  assert.equal(result.text, "Example Book\nTest Author");
  assert.equal(result.matches[0].title, "Example Book");
  assert.equal(result.matches[0].isbn, "9789190079249");
  const visionRequest = requests.find(request => request.url.includes("vision.googleapis.com"));
  assert.equal(visionRequest.options.headers["x-goog-api-key"], "test-vision-key");
  assert.equal(visionRequest.url.includes("test-vision-key"), false);
  const googleBooksRequest = requests.find(request => request.url.includes("googleapis.com/books"));
  assert.equal(new URL(googleBooksRequest.url).searchParams.get("key"), "test-google-books-key");
  assert.equal(new URL(googleBooksRequest.url).searchParams.get("q"), 'intitle:"Example Book" inauthor:"Test Author"');
});

test("uses Gemini title boundaries and metadata when Vision is not configured", async () => {
  const fakeFetch = async (url, options = {}) => {
    const requestUrl = String(url);
    if (requestUrl.includes("generativelanguage.googleapis.com")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        title: "Multiplicity & Synthesis", subtitle: "", authors: ["Rob Boyle", "Talia Dean"],
        publisher: "Posthuman Studios", publishedDate: "2022", edition: "Second Edition", format: "Sourcebook", series: "Eclipse Phase",
        confidence: { title: .99, subtitle: 0, authors: .95, publisher: .95, publishedDate: .7, edition: .99, format: .9, series: .99 }
      }) }] } }] });
    }
    if (requestUrl.includes("googleapis.com/books")) return Response.json({ items: [] });
    if (requestUrl.includes("openlibrary.org")) return Response.json({ docs: [] });
    throw new Error(`Unexpected request: ${url}`);
  };
  await assert.rejects(
    () => lookupBookCover("data:image/png;base64,aGVsbG8=", "", fakeFetch, { geminiApiKey: "gemini-key" }),
    error => error.code === "cover_no_match"
      && error.details?.draft?.source === "gemini"
      && error.details.draft.title === "Multiplicity & Synthesis"
      && error.details.draft.publisher === "Posthuman Studios"
      && error.attempts.some(attempt => attempt.provider === "Gemini cover extraction" && attempt.outcome === "matched")
  );
});

test("rejects unrelated catalog candidates that only overlap the Gemini title", async () => {
  const fakeFetch = async url => {
    const requestUrl = String(url);
    if (requestUrl.includes("generativelanguage.googleapis.com")) {
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
        title: "Character Options", subtitle: "", authors: ["Rob Boyle"],
        publisher: "Posthuman Studios", publishedDate: "2023", edition: "Second Edition", format: "Sourcebook", series: "Eclipse Phase",
        confidence: { title: .99, subtitle: 0, authors: .95, publisher: .95, publishedDate: .9, edition: .99, format: .9, series: .99 }
      }) }] } }] });
    }
    if (requestUrl.includes("googleapis.com/books")) return Response.json({ items: [{ id: "numenera", volumeInfo: {
      title: "Numenera Character Options", authors: ["Monte Cook"], publisher: "Monte Cook Games"
    } }, { id: "gatecrashing", volumeInfo: {
      title: "Eclipse Phase Gatecrashing", authors: ["Rob Boyle"], publisher: "Sandstorm Productions"
    } }] });
    if (requestUrl.includes("openlibrary.org")) return Response.json({ docs: [{ key: "/works/numenera", title: "Numenera Character Options", publisher: ["Monte Cook Games"] }] });
    throw new Error(`Unexpected request: ${url}`);
  };

  await assert.rejects(
    () => lookupBookCover("data:image/jpeg;base64,aGVsbG8=", "", fakeFetch, { geminiApiKey: "gemini-key" }),
    error => error.code === "cover_no_match"
      && error.details?.draft?.source === "gemini"
      && error.details.draft.title === "Character Options"
  );
});

test("keeps the Vision catalog match when Gemini is unavailable", async () => {
  const fakeFetch = async url => {
    const requestUrl = String(url);
    if (requestUrl.includes("vision.googleapis.com")) return Response.json({ responses: [{ fullTextAnnotation: { text: "Example Book\nTest Author" } }] });
    if (requestUrl.includes("generativelanguage.googleapis.com")) return new Response("rate limited", { status: 429 });
    if (requestUrl.includes("googleapis.com/books")) return Response.json({ items: [{ id: "book", volumeInfo: { title: "Example Book", authors: ["Test Author"] } }] });
    if (requestUrl.includes("openlibrary.org")) return Response.json({ docs: [] });
    throw new Error(`Unexpected request: ${url}`);
  };
  const result = await lookupBookCover(
    "data:image/jpeg;base64,aGVsbG8=", "", fakeFetch, { apiKey: "vision-key", geminiApiKey: "gemini-key" }
  );
  assert.equal(result.draft.source, "ocr");
  assert.equal(result.draft.title, "Example Book");
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].providerId, "book");
});

test("keeps the best duplicate cover candidate in either query order", async () => {
  const title = "Example Book";
  const otherLine = "Sample Essay";
  const description = "A detailed catalog record.";
  const matchesFor = async lines => {
    const queries = [];
    const providerFetch = async address => {
      const url = new URL(address);
      if (url.hostname === "vision.googleapis.com") {
        return Response.json({ responses: [{ fullTextAnnotation: { text: lines.join("\n") } }] });
      }
      if (url.hostname === "www.googleapis.com") {
        const query = url.searchParams.get("q");
        queries.push(query);
        const volumeInfo = query.startsWith(`intitle:"${title}"`) ? { title, description } : { title };
        return Response.json({ items: [{ id: "book", volumeInfo }] });
      }
      return Response.json({ docs: [] });
    };
    const result = await lookupBookCover("data:image/jpeg;base64,aGVsbG8=", "", providerFetch, { apiKey: "vision-key" });
    assert.ok(queries[0].startsWith(`intitle:"${lines[0]}"`));
    return result.matches;
  };
  const matches = await matchesFor([title, otherLine]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].description, description);
  assert.equal(matches[0].matchScore, 100);
  assert.deepEqual(await matchesFor([otherLine, title]), matches);
});

test("rejects loose catalog matches and uses an exact-ISBN Brave result", async () => {
  const fakeFetch = async url => {
    const requestUrl = String(url);
    if (requestUrl.includes("vision.googleapis.com")) {
      return Response.json({ responses: [{ fullTextAnnotation: { text: "STAR TREK\nADVENTURES\nTHE ROLEPLAYING GAME\nSpecies Sourcebook\nTM" } }] });
    }
    if (requestUrl.includes("googleapis.com/books")) {
      return Response.json({ items: [{ id: "wrong-google", volumeInfo: {
        title: "Star Trek Adventures: The Sciences Division",
        industryIdentifiers: [{ type: "ISBN_13", identifier: "9781910132852" }]
      } }] });
    }
    if (requestUrl.includes("openlibrary.org")) return Response.json({ docs: [] });
    if (requestUrl.includes("api.search.brave.com")) {
      return Response.json({ web: { results: [{
        title: "Star Trek Adventures RPG: Species Sourcebook | 978-1-80281-218-3",
        url: "https://example.test/978-1-80281-218-3",
        description: "The Species Sourcebook for Star Trek Adventures."
      }] } });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await lookupBookCover(
    "data:image/jpeg;base64,aGVsbG8=",
    "9781802812183",
    fakeFetch,
    { apiKey: "vision-key", braveSearchApiKey: "brave-key" }
  );

  assert.equal(result.matches[0].provider, "Brave Search");
  assert.equal(result.matches[0].isbn, "9781802812183");
  assert.match(result.matches[0].title, /Species Sourcebook/);
  assert.equal(result.matches.some(book => book.title.includes("Sciences Division")), false);
});

test("never stamps the scanned ISBN onto a provider candidate that reports another ISBN", async () => {
  const fakeFetch = async url => {
    if (String(url).includes("vision.googleapis.com")) {
      return Response.json({ responses: [{ fullTextAnnotation: { text: "Exact Example Title" } }] });
    }
    if (String(url).includes("googleapis.com/books")) {
      return Response.json({ items: [{ id: "google-other", volumeInfo: {
        title: "Exact Example Title",
        industryIdentifiers: [{ type: "ISBN_13", identifier: "9780306406157" }]
      } }] });
    }
    return Response.json({ docs: [] });
  };

  const result = await lookupBookCover(
    "data:image/jpeg;base64,aGVsbG8=",
    "9789190079249",
    fakeFetch,
    { apiKey: "vision-key" }
  );
  assert.equal(result.matches[0].isbn, "9780306406157");
  assert.notEqual(result.matches[0].isbn, "9789190079249");
});

test("requires server-side Vision configuration", async () => {
  await assert.rejects(
    () => lookupBookCover("data:image/jpeg;base64,aGVsbG8=", "9789190079249", async () => {}, {}),
    /Cover scanning is not configured/
  );
});

test("distinguishes a Vision outage, invalid annotation, and a readable response with no text", async () => {
  const cases = [
    [() => new Response(null, { status: 429 }), "provider_unavailable", "unavailable"],
    [() => new Response("not JSON"), "provider_unavailable", "invalid_response"],
    [() => Response.json({ responses: [{ fullTextAnnotation: { pages: [null] } }] }), "provider_unavailable", "invalid_response"],
    [() => Response.json({ responses: [{}] }), "cover_no_text", "no_text"]
  ];
  for (const [response, code, outcome] of cases) {
    await assert.rejects(
      () => lookupBookCover("data:image/png;base64,aGVsbG8=", "", async () => response(), { apiKey: "test-key" }),
      { code, attempts: [{ provider: "Google Cloud Vision", outcome }] }
    );
  }
});

test("keeps the OCR manual draft when every catalog lookup fails", async () => {
  const fakeFetch = async url => {
    const host = new URL(url).hostname;
    if (host === "vision.googleapis.com") {
      return Response.json({ responses: [{ fullTextAnnotation: { text: "Example Book" } }] });
    }
    if (host === "www.googleapis.com") return Response.json({ items: [null] });
    throw new TypeError("offline");
  };
  await assert.rejects(
    () => lookupBookCover("data:image/png;base64,aGVsbG8=", "", fakeFetch, { apiKey: "test-key" }),
    error => error.code === "provider_unavailable"
      && error.details.draft.title === "Example Book"
      && error.attempts.some(attempt => attempt.provider === "Google Books" && attempt.outcome === "invalid_response")
      && error.attempts.some(attempt => attempt.provider === "Open Library" && attempt.outcome === "unavailable")
  );
});

test("continues through Gemini and Open Library when Vision and Google Books fail", async () => {
  const fakeFetch = async url => {
    switch (new URL(url).hostname) {
      case "vision.googleapis.com": return new Response(null, { status: 503 });
      case "generativelanguage.googleapis.com":
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          title: "Example Book", authors: ["Test Author"], confidence: { title: .95 }
        }) }] } }] });
      case "www.googleapis.com": return Response.json({ items: [{ volumeInfo: { authors: {} } }] });
      default: return Response.json({ docs: [{ title: "Example Book", author_name: ["Test Author"] }] });
    }
  };
  const result = await lookupBookCover("data:image/png;base64,aGVsbG8=", "", fakeFetch, {
    apiKey: "test-key", geminiApiKey: "test-key"
  });
  assert.equal(result.draft.source, "gemini");
  assert.equal(result.matches[0].provider, "Open Library cover search");
  assert.equal(result.matches[0].title, "Example Book");
});
