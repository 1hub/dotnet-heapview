# NetWasm web viewer

A browser-based heap dump viewer: **[open it](https://1hub.github.io/dotnet-heapview/netwasm/)**.

The heap model and dump converters from `OneHub.Diagnostics.HeapView` are compiled to WebAssembly with
[NetWasm](https://github.com/zion-sati/NetWasm) and run in a Web Worker. The user interface is plain
HTML, CSS and JavaScript. The whole site is about 1.3 MB, and dumps are parsed locally in the browser;
they are never uploaded.

## Features

- Objects grouped by type, with size, retained size and count
- Sorting by any column, and search by type name or object address
- A retainers pane showing what keeps the selected object alive
- Counters stored in the dump, when present
- A virtualized tree that stays fast for types with many instances
- Opening dumps from the file picker, by drag and drop, or from a URL with `?dump=<url>`

## Supported Dump Formats

- `.gcdump`
- `.hprof`
- `.mono-heap`

## Development

NetWasm needs the .NET SDK 10.0.303 or newer. The first restore downloads the NetWasm compiler and its
tools from NuGet; no workload is needed.

```bash
dotnet publish src/OneHub.Tools.HeapView.NetWasm -c Release
```

The site is written to `src/OneHub.Tools.HeapView.NetWasm/bin/Release/net10.0-netwasm/publish`. Serve
that folder with any static web server, for example:

```bash
python3 -m http.server 8080 --directory src/OneHub.Tools.HeapView.NetWasm/bin/Release/net10.0-netwasm/publish
```

| File | Contents |
| --- | --- |
| `HeapExports.cs` | The `[JSExport]` methods the page calls: loading a dump, type groups, children, retainers and counters |
| `treegrid.mjs` | The virtualized, sortable tree grid used for every table |
| `app.mjs` | The page: loading dumps, search, tabs and the splitter |
| `index.html`, `app.css` | Markup and styles, with light and dark themes |

The [Web workflow](../../.github/workflows/dotnet-web.yml) publishes this viewer to GitHub Pages under
`/netwasm/`, next to the Avalonia web viewer.
