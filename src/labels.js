import { initLabels } from "./labels-client.js";

initLabels({ document, window, fetch: (...args) => fetch(...args) });
