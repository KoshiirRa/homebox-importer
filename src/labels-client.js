import QRCode from "qrcode";
import { jsPDF } from "jspdf";
import { createRequestCoordinator } from "./client-state.js";
import { labelBaseUrl, labelDestinationUrl, renderBrotherText } from "./label-print.js";

export function initLabels({ document, window, fetch, makeQr = QRCode.toDataURL }) {
  const elements = {
    locations: document.querySelector("#label-locations"), search: document.querySelector("#label-search"),
    baseUrl: document.querySelector("#label-base-url"),
    preset: document.querySelector("#label-preset"), selectAll: document.querySelector("#select-all"),
    presetHelp: document.querySelector("#preset-help"),
    generate: document.querySelector("#generate-labels"), print: document.querySelector("#print-labels"),
    message: document.querySelector("#label-message"), preview: document.querySelector("#label-preview")
  };
  let locations = [];
  const selectedLocationIds = new Set();
  const generations = createRequestCoordinator();
  let generatedLabels;

  async function jsonRequest(url) {
    const response = await fetch(url);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
    return body;
  }

  function invalidatePreview() {
    const hadPreview = generatedLabels || elements.generate.disabled;
    generations.cancel();
    generatedLabels = null;
    elements.preview.replaceChildren();
    elements.print.hidden = true;
    elements.generate.disabled = false;
    if (hadPreview) elements.message.textContent = "Settings changed. Generate labels again to print.";
  }

  function fitPreviewHeading(heading, preset) {
    const maximumSize = preset === "5163" || preset === "4x2" ? 16 : preset === "dk2205" ? 14 : 11;
    const maximumHeight = preset === "5160" ? 18 : preset === "dk2205" ? 68 : 64;
    heading.style.whiteSpace = preset === "5160" ? "nowrap" : "normal";
    heading.style.lineHeight = "1.05";
    heading.style.maxHeight = `${maximumHeight}px`;
    let size = maximumSize;
    heading.style.fontSize = `${size}pt`;
    while (size > 5 && (heading.scrollHeight > maximumHeight || heading.scrollWidth > heading.clientWidth + 1)) {
      size -= 0.5;
      heading.style.fontSize = `${size}pt`;
    }
  }

  function renderLocations(filter = "") {
    const needle = filter.trim().toLowerCase();
    elements.locations.replaceChildren();
    const visible = locations.filter(entry => needle
      ? entry.path.toLowerCase().includes(needle)
      : entry.isLocation);
    for (const location of visible) {
      const label = document.createElement("label");
      label.className = "location-choice";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = location.id;
      checkbox.checked = selectedLocationIds.has(location.id);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) selectedLocationIds.add(location.id);
        else selectedLocationIds.delete(location.id);
        invalidatePreview();
      });
      const text = document.createElement("span");
      text.textContent = location.assetId ? `${location.path} (${location.assetId})` : location.path;
      label.append(checkbox, text);
      elements.locations.append(label);
    }
  }

  async function generateLabels() {
    invalidatePreview();
    const selected = locations.filter(location => selectedLocationIds.has(location.id));
    if (!selected.length) {
      elements.message.textContent = "Select at least one box or location.";
      return;
    }
    let base;
    try {
      base = labelBaseUrl(elements.baseUrl.value);
    } catch {
      elements.message.textContent = "Enter a valid HTTP or HTTPS destination URL without credentials.";
      return;
    }

    const { id } = generations.start();
    const preset = elements.preset.value;
    elements.generate.disabled = true;
    elements.message.textContent = "Generating QR labels…";
    const labels = [];
    try {
      for (const location of selected) {
        const { name, path } = location;
        const asset = location.assetId || `ID ${location.id.slice(0, 8)}`;
        const instruction = "Scan to select this box";
        const label = document.createElement("article");
        label.className = "inventory-label";
        const qr = document.createElement("img");
        qr.alt = `QR code for ${name}`;
        const image = await makeQr(labelDestinationUrl(base, location.id), {
          margin: 0, width: 600, errorCorrectionLevel: "M"
        });
        if (!generations.isCurrent(id)) return;
        qr.src = image;
        await qr.decode();
        if (!generations.isCurrent(id)) return;
        const text = document.createElement("div");
        const heading = document.createElement("strong");
        heading.textContent = name;
        const pathLine = document.createElement("span");
        pathLine.textContent = path;
        const assetLine = document.createElement("code");
        assetLine.textContent = asset;
        const caption = document.createElement("small");
        caption.textContent = instruction;
        text.append(heading, pathLine, assetLine, caption);
        label.append(qr, text);
        labels.push({ label, heading, image, name, path, asset, instruction });
      }
      elements.preview.className = `label-grid preset-${preset}`;
      elements.preview.replaceChildren(...labels.map(entry => entry.label));
      for (const entry of labels) fitPreviewHeading(entry.heading, preset);
      generatedLabels = { preset, labels };
      elements.print.hidden = false;
      elements.print.textContent = preset === "dk2205" ? "Download print-ready PDF" : "Print";
      elements.message.textContent = `${labels.length} label${labels.length === 1 ? "" : "s"} ready to print.`;
    } catch {
      elements.preview.replaceChildren();
      elements.message.textContent = "Unable to generate labels. Check the destination URL and try again.";
    } finally {
      if (generations.isCurrent(id)) elements.generate.disabled = false;
    }
  }

  function downloadBrotherPdf(labels) {
    const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: [62, 50], compress: true });
    pdf.setProperties({ title: "HomeBox Box Labels", subject: "Brother QL-810WC / DK-2205 labels" });
    const canvas = document.createElement("canvas");
    for (const [index, label] of labels.entries()) {
      if (index) pdf.addPage([62, 50], "landscape");
      pdf.addImage(label.image, "PNG", 2.5, 10, 30, 30, undefined, "FAST");
      renderBrotherText(canvas, label);
      pdf.addImage(canvas, "PNG", 35, 0, 24, 50, undefined, "FAST");
    }
    pdf.save("homebox-box-labels-dk2205.pdf");
    elements.message.textContent = `${labels.length} exact-size label page${labels.length === 1 ? "" : "s"} downloaded. Print the PDF at Actual size.`;
  }

  elements.search.addEventListener("input", () => renderLocations(elements.search.value));
  const presetHelp = {
    dk2205: "Download the exact-size PDF, then print it at Actual size on 62 mm continuous media. Each label is 50 mm long.",
    "5160": "Use Avery 5160 letter-size stock and print at 100% scale.",
    "5163": "Use Avery 5163 letter-size stock and print at 100% scale.",
    "4x2": "Use 4 × 2 inch stock and print at 100% scale."
  };
  elements.preset.addEventListener("change", () => {
    elements.presetHelp.textContent = presetHelp[elements.preset.value];
    invalidatePreview();
  });
  elements.baseUrl.value = new URL(".", window.location.href).href;
  try {
    const stored = window.localStorage.getItem("labelBaseUrl");
    if (stored) elements.baseUrl.value = labelBaseUrl(stored).href;
  } catch {
    // The default also works when storage is blocked or contains an invalid URL.
  }
  elements.baseUrl.addEventListener("input", invalidatePreview);
  elements.baseUrl.addEventListener("change", () => {
    invalidatePreview();
    try {
      window.localStorage.setItem("labelBaseUrl", labelBaseUrl(elements.baseUrl.value).href);
    } catch {
      // A preference is optional. Generation validates the current input.
    }
  });
  elements.selectAll.addEventListener("click", () => {
    const checkboxes = [...elements.locations.querySelectorAll('input[type="checkbox"]')];
    if (!checkboxes.length) return;
    const shouldSelect = checkboxes.some(checkbox => !checkbox.checked);
    checkboxes.forEach(checkbox => {
      checkbox.checked = shouldSelect;
      if (shouldSelect) selectedLocationIds.add(checkbox.value);
      else selectedLocationIds.delete(checkbox.value);
    });
    invalidatePreview();
  });
  elements.generate.addEventListener("click", generateLabels);
  elements.print.addEventListener("click", () => {
    if (!generatedLabels) return;
    if (generatedLabels.preset !== "dk2205") {
      window.print();
      return;
    }
    try {
      downloadBrotherPdf(generatedLabels.labels);
    } catch {
      elements.message.textContent = "Unable to build the label PDF. Try downloading it again.";
    }
  });

  return jsonRequest("/api/label-destinations").then(result => {
    locations = result.sort((a, b) => a.path.localeCompare(b.path));
    renderLocations(elements.search.value);
    const locationCount = locations.filter(location => location.isLocation).length;
    elements.message.textContent = `${locationCount} locations shown. Search to find any HomeBox container or item.`;
  }).catch(error => { elements.message.textContent = error.message; });
}
