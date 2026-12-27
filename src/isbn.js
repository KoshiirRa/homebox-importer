export function normalizeIsbn(value) {
  const trimmed = String(value ?? "").trim();
  if (!/^\d[\d\s-]*[\dXx]$/.test(trimmed)) return "";
  return trimmed.replace(/[\s-]+/g, "").toUpperCase();
}

export function isValidIsbn(value) {
  const isbn = normalizeIsbn(value);
  if (isbn.length === 10 && /^\d{9}[\dX]$/.test(isbn)) {
    const sum = [...isbn].reduce((total, character, index) => {
      const number = character === "X" && index === 9 ? 10 : Number(character);
      return total + number * (10 - index);
    }, 0);
    return Number.isFinite(sum) && sum % 11 === 0;
  }
  if (isbn.length === 13 && /^(978|979)\d{10}$/.test(isbn)) {
    const sum = [...isbn].reduce((total, character, index) => total + Number(character) * (index % 2 ? 3 : 1), 0);
    return sum % 10 === 0;
  }
  return false;
}

export function validatedIsbn(value) {
  const isbn = normalizeIsbn(value);
  return isValidIsbn(isbn) ? isbn : "";
}

export function isbn13Key(value) {
  const isbn = validatedIsbn(value);
  if (isbn.length !== 10) return isbn;
  const prefix = `978${isbn.slice(0, 9)}`;
  const sum = [...prefix].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1), 0);
  return `${prefix}${(10 - sum % 10) % 10}`;
}

// Keep a conflicting ISBN visible to the import guard.
export function selectCatalogIsbn(values, scannedIsbn) {
  const reported = values.map(validatedIsbn).filter(Boolean);
  const scannedKey = isbn13Key(scannedIsbn);
  if (scannedKey && reported.some(isbn => isbn13Key(isbn) === scannedKey)) {
    return normalizeIsbn(scannedIsbn);
  }
  return reported[0] ?? "";
}
