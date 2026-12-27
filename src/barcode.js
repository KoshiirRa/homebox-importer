import { isbn13Key, validatedIsbn } from "./isbn.js";

const BARCODE_FORMAT_NAMES = new Map([
  ["6", "EAN_8"],
  ["EAN_8", "EAN_8"],
  ["EAN-8", "EAN_8"],
  ["EAN8", "EAN_8"],
  ["15", "UPC_E"],
  ["UPC_E", "UPC_E"],
  ["UPC-E", "UPC_E"],
  ["UPCE", "UPC_E"]
]);

export function normalizeBarcode(value) {
  const trimmed = String(value ?? "").trim();
  if (!/^\d[\d\s-]*\d$|^\d$/.test(trimmed)) return "";
  return trimmed.replace(/[\s-]+/g, "");
}

export function isValidGtin(value) {
  const barcode = normalizeBarcode(value);
  if (![8, 12, 13, 14].includes(barcode.length)) return false;
  const digits = [...barcode].map(Number);
  const checkDigit = digits.pop();
  const sum = digits.reverse().reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === checkDigit;
}

export function expandUpcE(value) {
  const barcode = normalizeBarcode(value);
  if (!/^[01]\d{7}$/.test(barcode)) return "";
  const [ns, d1, d2, d3, d4, d5, d6, check] = barcode;
  let upca11;
  if (d6 === "0" || d6 === "1" || d6 === "2") {
    upca11 = `${ns}${d1}${d2}${d6}0000${d3}${d4}${d5}`;
  } else if (d6 === "3") {
    upca11 = `${ns}${d1}${d2}${d3}00000${d4}${d5}`;
  } else if (d6 === "4") {
    upca11 = `${ns}${d1}${d2}${d3}${d4}00000${d5}`;
  } else {
    upca11 = `${ns}${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  }
  const upca = `${upca11}${check}`;
  return isValidGtin(upca) ? upca : "";
}

export function normalizeBarcodeFormat(format) {
  if (format === undefined || format === null) return "";
  return BARCODE_FORMAT_NAMES.get(String(format).trim().toUpperCase()) ?? "";
}

export function parseRetailBarcode(value, { format } = {}) {
  const barcode = normalizeBarcode(value);
  if (!barcode) return "";
  const normalizedFormat = normalizeBarcodeFormat(format);
  if (barcode.length === 8) {
    if (normalizedFormat === "UPC_E") return expandUpcE(barcode);
    if (normalizedFormat === "EAN_8") return isValidGtin(barcode) ? barcode : "";
    if (isValidGtin(barcode)) return barcode;
    return expandUpcE(barcode);
  }
  return isValidGtin(barcode) ? barcode : "";
}

export function parseLookupIdentifier(value, { format } = {}) {
  const isbn = validatedIsbn(value);
  if (isbn) {
    return {
      kind: "book",
      identifier: isbn13Key(isbn),
      input: isbn
    };
  }
  const barcode = parseRetailBarcode(value, { format });
  if (barcode) {
    return {
      kind: "media",
      identifier: barcode,
      input: barcode
    };
  }
  return null;
}
