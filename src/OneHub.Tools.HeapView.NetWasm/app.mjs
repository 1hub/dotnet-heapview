import { createWorker } from "./browser/OneHub.Tools.HeapView.NetWasm.worker-client.mjs";
import { TreeGrid } from "./treegrid.mjs";

const $ = (selector) => document.querySelector(selector);
const status = $("#status");
const searchBox = $("#search");
const numberFormat = new Intl.NumberFormat();
const formatNumber = (value) => numberFormat.format(value);

// The heap model runs in a Web Worker; every call returns a Promise.
const heap = await createWorker();

// Rows arrive as text, one per line, fields separated by tabs.
function parseRows(text, map) {
  const rows = [];
  for (const line of text.split("\n")) {
    if (line) rows.push(map(line.split("\t")));
  }
  return rows;
}

const objectRow = ([index, name, size, retained, count]) => ({
  data: { kind: "object", id: Number(index), name, size: Number(size), retained: Number(retained), count: Number(count) },
  hasChildren: Number(count) > 0,
});

const heapGrid = new TreeGrid($("#heap-grid"), {
  columns: [
    { key: "name", title: "Name" },
    { key: "size", title: "Size", numeric: true, format: formatNumber },
    { key: "retained", title: "Retained Size", numeric: true, format: formatNumber, width: "10rem" },
    { key: "count", title: "Count", numeric: true, format: formatNumber, width: "7rem" },
  ],
  sort: { key: "retained", descending: true },
  loadChildren: async (data) => parseRows(
    data.kind === "group" ? await heap.groupChildren(data.id) : await heap.objectChildren(data.id),
    objectRow),
  onSelect: showRetainers,
});

const retainerRow = ([index, name, depth, count]) => ({
  data: { id: Number(index), name, depth: Number(depth) },
  hasChildren: Number(count) > 0,
});

const retainersGrid = new TreeGrid($("#retainers-grid"), {
  columns: [
    { key: "name", title: "Name" },
    { key: "depth", title: "Distance to root", numeric: true, format: formatNumber, width: "10rem" },
  ],
  sort: { key: "depth", descending: false },
  loadChildren: async (data) => parseRows(await heap.retainers(data.id, false), retainerRow),
});

const countersGrid = new TreeGrid($("#counters-grid"), {
  columns: [
    { key: "name", title: "Name" },
    { key: "value", title: "Value", numeric: true, format: formatNumber, width: "12rem" },
  ],
  sort: { key: "name", descending: false },
});

// Calls whose results arrive after a newer call started are dropped.
let retainersRequest = 0;
async function showRetainers(data) {
  const request = ++retainersRequest;
  if (data.kind !== "object") {
    retainersGrid.setRoots([]);
    return;
  }
  const rows = parseRows(await heap.retainers(data.id, true), retainerRow);
  if (request !== retainersRequest) return;
  const [root] = retainersGrid.setRoots(rows);
  if (root) retainersGrid.expand(root);
}

let groupsRequest = 0;
async function showTypeGroups(search) {
  const request = ++groupsRequest;
  const rows = parseRows(await heap.typeGroups(search || null), ([id, name, size, retained, count]) => ({
    data: { kind: "group", id: Number(id), name, size: Number(size), retained: Number(retained), count: Number(count) },
    hasChildren: true,
  }));
  if (request !== groupsRequest) return;
  heapGrid.setRoots(rows);
  retainersGrid.setRoots([]);
}

let searchTimer;
searchBox.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => showTypeGroups(searchBox.value.trim()), 300);
});

async function load(bytes, name) {
  status.textContent = `Parsing ${name}…`;
  searchBox.disabled = true;
  const started = performance.now();
  try {
    const summary = await heap.loadDump(bytes, name);
    const seconds = ((performance.now() - started) / 1000).toFixed(2);
    status.textContent = `${name}: ${summary}. Parsed in ${seconds} s.`;
    document.title = `${name} - dotnet-heapview`;

    searchBox.value = "";
    searchBox.disabled = false;
    await showTypeGroups("");

    const counters = parseRows(await heap.counters(), ([name, value]) => ({ data: { name, value: Number(value) } }));
    countersGrid.setRoots(counters);
    $("#tabs").hidden = counters.length === 0;
    selectTab("heap-panel");
  } catch (e) {
    status.textContent = `Failed to load ${name}: ${e.message ?? e}`;
    console.error(e);
  }
}

async function loadFile(file) {
  load(new Uint8Array(await file.arrayBuffer()), file.name);
}

// Tabs

function selectTab(panelId) {
  for (const tab of document.querySelectorAll("[role=tab]")) {
    const selected = tab.dataset.panel === panelId;
    tab.setAttribute("aria-selected", selected);
    $(`#${tab.dataset.panel}`).hidden = !selected;
  }
}
for (const tab of document.querySelectorAll("[role=tab]")) {
  tab.addEventListener("click", () => selectTab(tab.dataset.panel));
}

// Splitter between the heap and retainers panes

const splitter = $("#splitter");
const heapPanel = $("#heap-panel");
function setTopHeight(px) {
  const max = heapPanel.clientHeight - 120;
  heapPanel.style.setProperty("--top-height", `${Math.max(80, Math.min(max, px))}px`);
}
splitter.addEventListener("pointerdown", (e) => {
  splitter.setPointerCapture(e.pointerId);
  splitter.classList.add("dragging");
  const startY = e.clientY;
  const startHeight = $("#heap-grid").offsetHeight;
  const move = (e) => setTopHeight(startHeight + e.clientY - startY);
  splitter.addEventListener("pointermove", move);
  splitter.addEventListener("pointerup", () => {
    splitter.removeEventListener("pointermove", move);
    splitter.classList.remove("dragging");
  }, { once: true });
});
splitter.addEventListener("keydown", (e) => {
  const step = e.key === "ArrowUp" ? -20 : e.key === "ArrowDown" ? 20 : 0;
  if (step) {
    setTopHeight($("#heap-grid").offsetHeight + step);
    e.preventDefault();
  }
});

// Opening files: picker, drag and drop, or ?dump=<url>

$("#file").addEventListener("change", (e) => {
  if (e.target.files[0]) loadFile(e.target.files[0]);
  e.target.value = "";
});

const overlay = $("#drop-overlay");
let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  dragDepth++;
  overlay.hidden = false;
});
document.addEventListener("dragleave", () => {
  if (dragDepth > 0 && --dragDepth === 0) overlay.hidden = true;
});
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  overlay.hidden = true;
  const file = e.dataTransfer.files[0];
  if (file) loadFile(file);
});

status.textContent = "Open or drop a .gcdump, .hprof or .mono-heap file.";

const dumpUrl = new URLSearchParams(location.search).get("dump");
if (dumpUrl) {
  status.textContent = `Downloading ${dumpUrl}…`;
  const response = await fetch(dumpUrl);
  if (response.ok) load(new Uint8Array(await response.arrayBuffer()), new URL(dumpUrl, location.href).pathname.split("/").pop());
  else status.textContent = `Failed to download ${dumpUrl}: ${response.status} ${response.statusText}`;
}
