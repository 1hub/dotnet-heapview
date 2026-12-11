# dotnet-heapview

dotnet-heapview is a set of tools for inspecting managed heap dumps.

## Tools

- [dotnet-heapview](src/OneHub.Tools.HeapView/README.md) is the desktop heap dump viewer.
- [dotnet-heapview-mcp](src/OneHub.Tools.HeapView.Mcp/README.md) is a Model Context Protocol server for heap analysis from AI coding agents and MCP clients.
- The web viewers open heap dumps in the browser, with no installation. Dumps are parsed locally and never leave your machine.
  - [Web viewer](https://1hub.github.io/dotnet-heapview/) is the desktop viewer's Avalonia UI running on .NET WebAssembly (`src/OneHub.Tools.HeapView.Web`).
  - [NetWasm web viewer](https://1hub.github.io/dotnet-heapview/netwasm/) is a lightweight HTML viewer whose heap model is compiled with [NetWasm](https://github.com/zion-sati/NetWasm) ([details](src/OneHub.Tools.HeapView.NetWasm/README.md)).

The shared heap model and dump converters live in `src/OneHub.Diagnostics.HeapView`.

## Supported Dump Formats

- `.gcdump`
- `.hprof`
- `.mono-heap`

## Development

Build the solution with:

```powershell
dotnet build src/src.sln
```

Run the desktop viewer from source with:

```powershell
dotnet run --project src/OneHub.Tools.HeapView -- <path-to-dump>
```

Run the MCP server from source with:

```powershell
dotnet run --project src/OneHub.Tools.HeapView.Mcp
```

The web viewers are not part of `src/src.sln`, because they need their own toolchains. See the [NetWasm web viewer](src/OneHub.Tools.HeapView.NetWasm/README.md#development) for how to build and run it.
