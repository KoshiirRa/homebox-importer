export function normalizeBarcode(value) {
  return String(value ?? "").replace(/\D/g, "");
}

export function isValidGtin(value) {
  const barcode = normalizeBarcode(value);
  if (![8, 12, 13, 14].includes(barcode.length)) return false;
  const digits = [...barcode].map(Number);
  const checkDigit = digits.pop();
  const sum = digits.reverse().reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === checkDigit;
}

// Whole segments of a provider category path, so "DVD & Blu-ray Players" is not a DVD.
const CATEGORY_TYPES = [
  ["Video Game", new Set(["video game software", "video games", "pc games", "computer games"])],
  ["Movie", new Set(["dvds & videos", "movies", "movies & tv", "dvd", "dvds", "blu-ray", "blu-ray discs"])],
  ["Music", new Set(["music & sound recordings", "music", "music cds", "cds", "records & lps", "vinyl records", "music cassette tapes"])],
  ["Book", new Set(["books", "print books"])]
];

const TITLE_TYPES = [
  ["Video Game", /\b(?:video game|nintendo (?:switch|ds|3ds|64)|playstation(?: ?[1-5])?|ps[2-5]|xbox(?: 360| one| series [xs])?|wii(?: u)?|game ?boy(?: advance| color)?|gamecube)\b/],
  ["Movie", /\b(?:blu-?ray|dvd|4k ultra hd)\b/],
  ["Music", /\b(?:audio cd|music cd|compact disc|vinyl (?:lp|record)|record album|cassette album)\b|[[(]vinyl[\])]/]
];

// Hardware, accessories and blank media name a platform or format without being that media.
const ACCESSORY_WORDS = /\b(?:accessor(?:y|ies)|adapters?|adaptors?|bags?|batter(?:y|ies)|blank|brush|burner|cables?|cameras?|cases?|chargers?|cleaner|cleaning|consoles?|controllers?|cords?|cover|dock|drive|dvd[-+]r(?:w)?|headphones|headset|holder|keyboard|mount|mouse|players?|protector|rack|recordable|recorder|remote|shelf|skin|sleeves?|stand|storage|tower)\b/;

function classifyProduct(item) {
  const category = String(item.category ?? "").toLowerCase();
  const segments = category.split(">").map(segment => segment.trim());
  const categorized = CATEGORY_TYPES.find(([, names]) => segments.some(segment => names.has(segment)));
  if (categorized) return categorized[0];

  const title = String(item.title ?? "").toLowerCase();
  if (ACCESSORY_WORDS.test(`${category} ${title}`)) return "Item";
  return TITLE_TYPES.find(([, pattern]) => pattern.test(title))?.[0] ?? "Item";
}

export async function lookupMedia(barcodeValue, fetchImpl = fetch, { discogsToken = "", upcItemDbApiKey = "" } = {}) {
  const barcode = normalizeBarcode(barcodeValue);
  if (!isValidGtin(barcode)) throw new OperationalError("invalid_identifier", "Enter a valid UPC, EAN, or GTIN barcode", { status: 400 });

  if (discogsToken) {
    const discogsUrl = new URL("https://api.discogs.com/database/search");
    discogsUrl.searchParams.set("barcode", barcode);
    discogsUrl.searchParams.set("type", "release");
    discogsUrl.searchParams.set("per_page", "5");
    const discogsResponse = await fetchImpl(discogsUrl, {
      headers: {
        Authorization: `Discogs token=${discogsToken.replace(/^Discogs\s+token=/i, "")}`,
        "User-Agent": "HomeBoxImporter/0.1 +https://github.com/KoshiirRa/homebox-importer"
      }
    });
    if (discogsResponse.ok) {
      const data = await discogsResponse.json();
      const matches = (data.results ?? []).map(release => {
        const [creditedArtist, ...titleParts] = String(release.title ?? "").split(" - ");
        return {
          provider: "Discogs",
          providerId: String(release.id),
          barcode,
          title: titleParts.length ? titleParts.join(" - ") : creditedArtist || "Untitled release",
          mediaType: "Music",
          creators: titleParts.length ? [creditedArtist] : [],
          manufacturer: release.label?.[0] ?? "",
          modelNumber: release.catno ?? "",
          releaseDate: release.year ? String(release.year) : "",
          description: (release.format ?? []).join(", "),
          imageUrl: release.cover_image ?? release.thumb ?? "",
          quantity: 1
        };
      });
      if (matches.length) return matches;
    } else {
      throw new Error(`Discogs lookup failed (${discogsResponse.status})`);
    }
  }

  const musicBrainzUrl = new URL("https://musicbrainz.org/ws/2/release/");
  musicBrainzUrl.searchParams.set("query", `barcode:${barcode}`);
  musicBrainzUrl.searchParams.set("fmt", "json");
  musicBrainzUrl.searchParams.set("limit", "5");
  const musicResponse = await fetchImpl(musicBrainzUrl, {
    headers: { "User-Agent": "HomeBox-Importer/0.1 (+https://github.com/KoshiirRa/homebox-importer)" }
  });
  if (musicResponse.ok) {
    const data = await musicResponse.json();
    const matches = (data.releases ?? []).map(release => ({
      provider: "MusicBrainz",
      providerId: release.id,
      barcode,
      title: release.title || "Untitled release",
      mediaType: "Music",
      creators: (release["artist-credit"] ?? []).map(credit => credit.name).filter(Boolean),
      manufacturer: release["label-info"]?.[0]?.label?.name ?? "",
      modelNumber: release["label-info"]?.[0]?.["catalog-number"] ?? "",
      releaseDate: release.date ?? "",
      description: (release.media ?? []).map(medium => medium.format).filter(Boolean).join(", "),
      imageUrl: `https://coverartarchive.org/release/${release.id}/front-250`,
      quantity: 1
    }));
    if (matches.length) return matches;
  }

  const upcUrl = new URL(upcItemDbApiKey
    ? "https://api.upcitemdb.com/prod/v1/lookup"
    : "https://api.upcitemdb.com/prod/trial/lookup");
  upcUrl.searchParams.set("upc", barcode);
  const headers = { "User-Agent": "HomeBox-Importer/0.1 (+https://github.com/KoshiirRa/homebox-importer)" };
  if (upcItemDbApiKey) {
    headers.user_key = upcItemDbApiKey;
    headers.key_type = "3scale";
  }
  const upcResponse = await fetchImpl(upcUrl, { headers });
  if (upcResponse.ok) {
    const data = await upcResponse.json();
    const matches = (data.items ?? []).map(item => ({
      provider: "UPCitemdb",
      providerId: item.ean || item.upc || barcode,
      barcode,
      title: item.title || "Untitled item",
      mediaType: classifyProduct(item),
      creators: [],
      manufacturer: item.brand ?? "",
      modelNumber: item.model ?? "",
      releaseDate: "",
      description: item.description ?? "",
      imageUrl: item.images?.[0] ?? "",
      quantity: 1
    }));
    if (matches.length) return matches;
  } else if (![400, 404].includes(upcResponse.status)) {
    throw new Error(`UPCitemdb lookup failed (${upcResponse.status})`);
  }

  throw new OperationalError("provider_no_match", `No product metadata found for barcode ${barcode}`, { status: 404 });
}
import { OperationalError } from "./operational-errors.js";
