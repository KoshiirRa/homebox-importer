export function labelBaseUrl(value) {
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Enter an HTTP or HTTPS destination URL without credentials.");
  }
  return url;
}

export function labelDestinationUrl(base, id) {
  const target = new URL(base);
  target.searchParams.set("destination", id);
  return target.href;
}

function wrapText(context, text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/u)) {
    const next = line ? `${line} ${word}` : word;
    if (line && context.measureText(next).width > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  return [...lines, line];
}

export function renderBrotherText(canvas, { name, path, asset, instruction }) {
  // Rasterize at approximately 300 dpi so the PDF can use the browser's
  // Unicode font fallback instead of the PDF standard fonts' limited glyphs.
  const pixelsPerMm = 12;
  canvas.width = 24 * pixelsPerMm;
  canvas.height = 50 * pixelsPerMm;
  const context = canvas.getContext("2d");
  const width = 24;
  context.scale(pixelsPerMm, pixelsPerMm);
  context.textBaseline = "top";

  let nameSize = 5;
  let nameLines;
  do {
    context.font = `bold ${nameSize}px system-ui`;
    nameLines = wrapText(context, name, width);
    if (nameLines.length * nameSize * 1.2 <= 18 || nameSize <= 2.5) break;
    nameSize -= 0.5;
  } while (true);
  let y = 5;
  for (const line of nameLines.slice(0, Math.floor(18 / (nameSize * 1.2)))) {
    context.fillText(line, 0, y, width);
    y += nameSize * 1.2;
  }
  y += 1;
  context.font = "2.5px system-ui";
  for (const line of wrapText(context, path, width).slice(0, 3)) {
    context.fillText(line, 0, y, width);
    y += 3;
  }
  context.font = "bold 3px monospace";
  context.fillText(asset, 0, y + 1, width);
  context.font = "2.3px system-ui";
  context.fillText(instruction, 0, 44, width);
  return canvas;
}
