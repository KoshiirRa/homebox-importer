import { BrowserMultiFormatReader } from "@zxing/browser";
import { initClient } from "./client-app.js";

initClient({
  document,
  window,
  fetch: (...args) => fetch(...args),
  createScanner: () => new BrowserMultiFormatReader()
});
