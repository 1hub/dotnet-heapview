// A virtualized tree grid: sortable columns, lazily loaded children, keyboard navigation.
// Only the rows in view are in the DOM, so a node can have hundreds of thousands of children.
//
//   const grid = new TreeGrid(element, {
//     columns: [{ key, title, numeric?, format?, render?, width? }],  // the first column holds the tree
//     loadChildren: async (data) => [{ data, hasChildren }],  // omit for a flat list
//     sort: { key, descending },
//     onSelect: (data) => {},
//     rowClass: (data) => "class-name",
//     emptyText: "Shown when there are no rows",
//   });
//   grid.setRoots([{ data, hasChildren }]);

export class TreeGrid {
  #columns;
  #loadChildren;
  #onSelect;
  #rowClass;
  #emptyText;
  #sort;
  #roots = [];
  #visible = [];
  #selected = null;
  #generation = 0;
  #rowHeight = 0;
  #renderQueued = false;
  #header;
  #viewport;
  #spacer;
  #body;

  constructor(element, { columns, loadChildren = null, sort = null, onSelect = null, rowClass = null, emptyText = "" }) {
    this.#columns = columns;
    this.#rowClass = rowClass;
    this.#emptyText = emptyText;
    this.#loadChildren = loadChildren;
    this.#onSelect = onSelect;
    this.#sort = sort;

    element.classList.add("treegrid");
    element.style.setProperty("--columns",
      columns.map((c, i) => c.width ?? (i === 0 ? "minmax(0, 1fr)" : "8rem")).join(" "));

    this.#header = div("treegrid-header");
    this.#header.setAttribute("role", "row");
    for (const column of columns) {
      const cell = div("treegrid-cell" + (column.numeric ? " numeric" : ""));
      cell.setAttribute("role", "columnheader");
      cell.textContent = column.title;
      cell.addEventListener("click", () => this.sortBy(column.key));
      column.headerCell = cell;
      this.#header.append(cell);
    }

    this.#viewport = div("treegrid-viewport");
    this.#viewport.tabIndex = 0;
    this.#viewport.setAttribute("role", "treegrid");
    this.#spacer = div("treegrid-spacer");
    this.#body = div("treegrid-body");
    this.#spacer.append(this.#body);
    this.#viewport.append(this.#spacer);
    element.replaceChildren(this.#header, this.#viewport);

    this.#viewport.addEventListener("scroll", () => this.#queueRender());
    this.#viewport.addEventListener("keydown", (e) => this.#onKeyDown(e));
    this.#body.addEventListener("click", (e) => this.#onClick(e));
    this.#body.addEventListener("dblclick", (e) => {
      const node = this.#nodeFromEvent(e);
      if (node) this.toggle(node);
    });
    new ResizeObserver(() => this.#queueRender()).observe(this.#viewport);
    this.#updateSortIndicators();
  }

  /** Replaces all rows. Returns the root nodes, which `expand` accepts. */
  setRoots(rows) {
    this.#generation++;
    this.#roots = rows.map((row) => makeNode(row, null, 0));
    this.#sortNodes(this.#roots);
    this.#selected = null;
    this.#viewport.scrollTop = 0;
    this.#refresh();
    return this.#roots;
  }

  sortBy(key) {
    const column = this.#columns.find((c) => c.key === key);
    const descending = this.#sort?.key === key ? !this.#sort.descending : !!column.numeric;
    this.#sort = { key, descending };
    this.#updateSortIndicators();
    const sortTree = (nodes) => {
      this.#sortNodes(nodes);
      for (const node of nodes) if (node.children) sortTree(node.children);
    };
    sortTree(this.#roots);
    this.#refresh();
    if (this.#selected) this.#scrollIntoView(this.#visible.indexOf(this.#selected));
  }

  async expand(node) {
    if (node.expanded || !node.hasChildren) return;
    if (!node.children) {
      if (node.loading) return;
      node.loading = true;
      this.#queueRender();
      const generation = this.#generation;
      let rows;
      try {
        rows = await this.#loadChildren(node.data);
      } finally {
        node.loading = false;
      }
      if (generation !== this.#generation) return;
      node.children = rows.map((row) => makeNode(row, node, node.depth + 1));
      this.#sortNodes(node.children);
      if (node.children.length === 0) node.hasChildren = false;
    }
    node.expanded = node.hasChildren;
    this.#refresh();
  }

  collapse(node) {
    if (!node.expanded) return;
    node.expanded = false;
    // Keep the selection visible when it was inside the collapsed subtree.
    for (let n = this.#selected; n; n = n.parent) {
      if (n.parent === node) { this.#select(node); break; }
    }
    this.#refresh();
  }

  toggle(node) {
    if (node.expanded) this.collapse(node); else this.expand(node);
  }

  #sortNodes(nodes) {
    if (!this.#sort) return;
    const { key, descending } = this.#sort;
    const sign = descending ? -1 : 1;
    nodes.sort((a, b) => {
      const x = a.data[key], y = b.data[key];
      return sign * (typeof x === "string" ? x.localeCompare(y) : x - y);
    });
  }

  #updateSortIndicators() {
    for (const column of this.#columns) {
      const sorted = this.#sort?.key === column.key;
      column.headerCell.dataset.sort = sorted ? (this.#sort.descending ? "desc" : "asc") : "";
      column.headerCell.setAttribute("aria-sort",
        sorted ? (this.#sort.descending ? "descending" : "ascending") : "none");
    }
  }

  // Rebuilds the flat list of visible rows from the expanded nodes.
  #refresh() {
    const visible = [];
    const stack = [];
    for (let i = this.#roots.length - 1; i >= 0; i--) stack.push(this.#roots[i]);
    while (stack.length) {
      const node = stack.pop();
      visible.push(node);
      if (node.expanded) {
        for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
      }
    }
    this.#visible = visible;
    this.#queueRender();
  }

  #queueRender() {
    if (this.#renderQueued) return;
    this.#renderQueued = true;
    requestAnimationFrame(() => {
      this.#renderQueued = false;
      this.#render();
    });
  }

  #render() {
    if (!this.#rowHeight) {
      this.#rowHeight = parseFloat(getComputedStyle(this.#viewport).getPropertyValue("--row-height")) || 24;
    }
    const rowHeight = this.#rowHeight;
    this.#spacer.style.height = `${this.#visible.length * rowHeight}px`;

    const overscan = 10;
    const first = Math.max(0, Math.floor(this.#viewport.scrollTop / rowHeight) - overscan);
    const last = Math.min(this.#visible.length,
      Math.ceil((this.#viewport.scrollTop + this.#viewport.clientHeight) / rowHeight) + overscan);
    this.#body.style.transform = `translateY(${first * rowHeight}px)`;

    const rows = [];
    for (let i = first; i < last; i++) rows.push(this.#renderRow(this.#visible[i], i));
    if (!rows.length && this.#emptyText) rows.push(Object.assign(div("treegrid-empty"), { textContent: this.#emptyText }));
    this.#body.replaceChildren(...rows);
  }

  #renderRow(node, index) {
    const extraClass = this.#rowClass?.(node.data);
    const row = div("treegrid-row" + (node === this.#selected ? " selected" : "") + (extraClass ? ` ${extraClass}` : ""));
    row.setAttribute("role", "row");
    row.dataset.index = index;
    if (node.hasChildren) row.setAttribute("aria-expanded", node.expanded);

    this.#columns.forEach((column, i) => {
      const value = node.data[column.key];
      const text = column.format ? column.format(value) : String(value);
      // A column's render() returns the cell's content; text is the fallback and the tooltip.
      const content = column.render ? column.render(value, node.data, text) : text;
      const cell = div("treegrid-cell" + (column.numeric ? " numeric" : ""));
      cell.setAttribute("role", "gridcell");
      if (i === 0) {
        cell.style.paddingLeft = `calc(.35rem + ${node.depth} * var(--indent))`;
        const toggle = document.createElement("span");
        toggle.className = "treegrid-toggle";
        toggle.textContent = node.loading ? "…" : node.hasChildren ? "›" : "";
        const label = document.createElement("span");
        label.className = "treegrid-label";
        label.append(content);
        cell.append(toggle, label);
        cell.title = text;
      } else {
        cell.append(content);
      }
      row.append(cell);
    });
    return row;
  }

  #nodeFromEvent(e) {
    const row = e.target.closest(".treegrid-row");
    return row ? this.#visible[Number(row.dataset.index)] : null;
  }

  #onClick(e) {
    const node = this.#nodeFromEvent(e);
    if (!node) return;
    this.#select(node);
    if (e.target.classList.contains("treegrid-toggle")) this.toggle(node);
    this.#viewport.focus({ preventScroll: true });
  }

  #select(node) {
    if (this.#selected === node) return;
    this.#selected = node;
    this.#queueRender();
    this.#onSelect?.(node.data);
  }

  #onKeyDown(e) {
    const count = this.#visible.length;
    if (!count) return;
    let index = this.#selected ? this.#visible.indexOf(this.#selected) : -1;
    const page = Math.max(1, Math.floor(this.#viewport.clientHeight / this.#rowHeight) - 1);
    const node = this.#selected;

    switch (e.key) {
      case "ArrowDown": index = Math.min(count - 1, index + 1); break;
      case "ArrowUp": index = Math.max(0, index - 1); break;
      case "PageDown": index = Math.min(count - 1, index + page); break;
      case "PageUp": index = Math.max(0, index - page); break;
      case "Home": index = 0; break;
      case "End": index = count - 1; break;
      case "ArrowRight":
        if (node?.hasChildren && !node.expanded) { this.expand(node); e.preventDefault(); return; }
        if (node?.expanded) index++;
        break;
      case "ArrowLeft":
        if (node?.expanded) { this.collapse(node); e.preventDefault(); return; }
        if (node?.parent) index = this.#visible.indexOf(node.parent);
        break;
      case "Enter":
      case " ":
        if (node) this.toggle(node);
        e.preventDefault();
        return;
      default:
        return;
    }
    e.preventDefault();
    if (index >= 0 && index < count) {
      this.#select(this.#visible[index]);
      this.#scrollIntoView(index);
    }
  }

  #scrollIntoView(index) {
    if (index < 0) return;
    const top = index * this.#rowHeight;
    const viewport = this.#viewport;
    if (top < viewport.scrollTop) viewport.scrollTop = top;
    else if (top + this.#rowHeight > viewport.scrollTop + viewport.clientHeight)
      viewport.scrollTop = top + this.#rowHeight - viewport.clientHeight;
  }
}

function makeNode({ data, hasChildren = false }, parent, depth) {
  return { data, hasChildren, parent, depth, children: null, expanded: false, loading: false };
}

function div(className) {
  const element = document.createElement("div");
  element.className = className;
  return element;
}
