const trimTrailingSlash = value => value.replace(/\/+$/, "");
// HomeBox v0.26.2's DetailsMixin sets description.MaxLen(1000). Ent counts UTF-8 bytes.
const HOMEBOX_DESCRIPTION_BYTES = 1000;

export function truncateUtf8(value, maxBytes = HOMEBOX_DESCRIPTION_BYTES) {
  const text = String(value ?? "");
  const encoder = new TextEncoder();
  if (encoder.encode(text).byteLength <= maxBytes) return text;
  let result = "";
  let byteLength = 0;
  for (const character of text) {
    const characterBytes = encoder.encode(character).byteLength;
    if (byteLength + characterBytes > maxBytes) break;
    result += character;
    byteLength += characterBytes;
  }
  return result;
}

export class HomeboxClient {
  constructor({ baseUrl, apiKey, fetchImpl = fetch }) {
    if (!baseUrl) throw new Error("HOMEBOX_URL is required");
    this.baseUrl = trimTrailingSlash(baseUrl);
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }

  async request(path, options = {}) {
    const headers = new Headers(options.headers);
    headers.set("Accept", "application/json");
    if (options.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    if (this.apiKey) headers.set("Authorization", `Bearer ${this.apiKey}`);

    const response = await this.fetch(`${this.baseUrl}/api${path}`, {
      ...options,
      headers
    });
    const text = await response.text();
    let body = null;
    if (text) {
      try { body = JSON.parse(text); } catch { body = text; }
    }
    if (!response.ok) {
      const detail = typeof body === "object" ? JSON.stringify(body) : body;
      throw new Error(`HomeBox ${response.status}: ${detail || response.statusText}`);
    }
    return body;
  }

  status() {
    return this.request("/v1/status");
  }

  entityTypes() {
    return this.request("/v1/entity-types");
  }

  async entities({ page = 1, pageSize = 500, parentIds = [] } = {}) {
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    for (const parentId of parentIds) params.append("parentIds", parentId);
    return this.request(`/v1/entities?${params}`);
  }

  entity(id) {
    return this.request(`/v1/entities/${encodeURIComponent(id)}`);
  }

  customFieldNames() {
    return this.request("/v1/entities/fields");
  }

  async allEntities({ pageSize = 500 } = {}) {
    const items = [];
    for (let page = 1; ; page += 1) {
      const result = await this.entities({ page, pageSize });
      const pageItems = Array.isArray(result) ? result : result?.items ?? [];
      items.push(...pageItems);
      if (Array.isArray(result) || pageItems.length < pageSize || items.length >= Number(result?.total ?? Infinity)) break;
    }
    return items;
  }

  async entityPaths() {
    const tree = await this.request("/v1/entities/tree?withItems=true");
    const paths = new Map();
    const walk = (nodes, ancestors = []) => {
      for (const node of nodes ?? []) {
        const path = [...ancestors, node.name];
        paths.set(node.id, path.join(" → "));
        walk(node.children, path);
      }
    };
    walk(Array.isArray(tree) ? tree : []);
    return paths;
  }

  updateEntity(id, payload) {
    return this.request(`/v1/entities/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(payload)
    });
  }

  async boxContents(id) {
    const [box, result] = await Promise.all([
      this.entity(id),
      this.entities({ parentIds: [id] })
    ]);
    const children = Array.isArray(result) ? result : result?.items ?? [];
    return {
      box: {
        id: box.id,
        assetId: box.assetId || "",
        name: box.name,
        description: box.description || "",
        itemCount: children.length
      },
      items: children.filter(item => !item.archived).map(item => ({
        id: item.id,
        assetId: item.assetId || "",
        name: item.name,
        quantity: Number(item.quantity ?? 1),
        itemCount: Number(item.itemCount ?? 0),
        isLocation: Boolean(item.entityType?.isLocation),
        entityType: item.entityType?.name || ""
      }))
    };
  }

  async locations() {
    const tree = await this.request("/v1/entities/tree?withItems=false");
    return this.flattenTree(tree);
  }

  flattenTree(tree, locationIds = null) {
    const flatten = (nodes, ancestors = []) => nodes.flatMap(node => {
      const path = [...ancestors, node.name];
      return [
        {
          id: node.id, assetId: node.assetId || "", name: node.name, path: path.join(" → "),
          ...(locationIds ? { isLocation: locationIds.has(node.id) } : {})
        },
        ...flatten(node.children ?? [], path)
      ];
    });
    return flatten(Array.isArray(tree) ? tree : []);
  }

  async labelDestinations() {
    const [locationTree, fullTree] = await Promise.all([
      this.request("/v1/entities/tree?withItems=false"),
      this.request("/v1/entities/tree?withItems=true")
    ]);
    const locationIds = new Set(this.flattenTree(locationTree).map(location => location.id));
    return this.flattenTree(fullTree, locationIds);
  }

  async defaultItemTypeId() {
    const types = await this.entityTypes();
    const preferred = types.find(type => !type.isLocation && type.name.toLowerCase() === "item")
      ?? types.find(type => !type.isLocation);
    return preferred?.id ?? null;
  }

  async createBook({ title, subtitle = "", authors = [], description = "", isbn = "", publisher = "", publishedDate = "", edition = "", format = "", alternateIdentifierType = "", alternateIdentifier = "", parentId, coverUrl = "" }) {
    const normalizedTitle = title.trim();
    const normalizedSubtitle = subtitle.trim();
    const inventoryTitle = normalizedSubtitle && !normalizedTitle.toLocaleLowerCase().includes(normalizedSubtitle.toLocaleLowerCase())
      ? `${normalizedTitle}${/[:\-–—]\s*$/.test(normalizedTitle) ? " " : ": "}${normalizedSubtitle}`
      : normalizedTitle;
    return this.createInventoryItem({
      title: inventoryTitle,
      creators: authors,
      description,
      barcode: isbn,
      manufacturer: publisher,
      modelNumber: isbn,
      releaseDate: publishedDate,
      parentId,
      imageUrl: coverUrl,
      mediaType: "Book",
      identifierName: "ISBN",
      extraFields: [
        edition ? { name: "Edition or Printing", type: "text", textValue: edition } : null,
        format ? { name: "Format", type: "text", textValue: format } : null,
        alternateIdentifier ? {
          name: "Other Identifier", type: "text",
          textValue: alternateIdentifierType ? `${alternateIdentifierType}: ${alternateIdentifier}` : alternateIdentifier
        } : null
      ].filter(Boolean)
    });
  }

  async createInventoryItem({ title, creators = [], description = "", barcode = "", manufacturer = "", modelNumber = "", releaseDate = "", parentId, imageUrl = "", mediaType = "Item", quantity = 1, identifierName = "Barcode", extraFields = [] }) {
    const entityTypeId = await this.defaultItemTypeId();
    const resolvedQuantity = Math.max(1, Number.parseInt(quantity, 10) || 1);
    const boundedDescription = truncateUtf8(description);
    const created = await this.request("/v1/entities", {
      method: "POST",
      body: JSON.stringify({
        name: title,
        description: boundedDescription,
        parentId: parentId || null,
        quantity: resolvedQuantity,
        ...(entityTypeId ? { entityTypeId } : {})
      })
    });

    const notes = [
      creators.length ? `Creators: ${creators.join(", ")}` : "",
      releaseDate ? `Released: ${releaseDate}` : "",
      imageUrl ? `Image: ${imageUrl}` : "",
      "Imported by HomeBox Importer"
    ].filter(Boolean).join("\n");

    const update = {
      id: created.id,
      name: title,
      description: boundedDescription,
      parentId: parentId || null,
      quantity: resolvedQuantity,
      assetId: created.assetId || "",
      manufacturer,
      ...(modelNumber || barcode ? { modelNumber: modelNumber || barcode } : {}),
      notes,
      ...(barcode ? { serialNumber: barcode } : {}),
      tagIds: created.tags?.map(tag => tag.id) ?? [],
      fields: [
        ...(barcode ? [{ name: identifierName, type: "text", textValue: barcode }] : []),
        { name: "Creators", type: "text", textValue: creators.join(", ") },
        { name: "Media Type", type: "text", textValue: mediaType },
        ...extraFields
      ]
    };
    const resolvedTypeId = entityTypeId || created.entityType?.id;
    if (resolvedTypeId) update.entityTypeId = resolvedTypeId;

    return this.request(`/v1/entities/${created.id}`, {
      method: "PUT",
      body: JSON.stringify(update)
    });
  }
}
