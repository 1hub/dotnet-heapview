using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using Graphs;
using OneHub.Diagnostics.HeapView;

namespace OneHub.Tools.HeapView.NetWasm;

/// <summary>
/// The heap model exposed to the page. Rows cross to JavaScript as text: one row per line,
/// fields separated by tabs. The page sorts and lays out the rows; this side owns the graph.
/// </summary>
public static partial class HeapExports
{
    private static HeapSnapshot? snapshot;
    private static List<TypeGroup> groups = new();

    private sealed class TypeGroup(string name)
    {
        public string Name { get; } = name;
        public ulong Size;
        public ulong RetainedSize;
        public List<NodeIndex> Nodes { get; } = new();
    }

    /// <summary>Parses a dump and returns a one-line summary, or throws.</summary>
    [JSExport("loadDump")]
    public static string LoadDump(byte[] data, string fileName)
    {
        snapshot = null;
        groups = new();

        var stream = new MemoryStream(data, writable: false);
        string extension = Path.GetExtension(fileName).ToLowerInvariant();
        snapshot = extension switch
        {
            ".hprof" => HProfConverter.Convert(stream),
            ".mono-heap" => MonoHeapSnapshotConverter.Convert(stream),
            _ => new HeapSnapshot(new GCHeapDump(stream, fileName)),
        };

        var graph = snapshot.MemoryGraph;
        return $"{(int)graph.NodeIndexLimit:N0} objects, {graph.TotalSize:N0} bytes, {(int)graph.NodeTypeIndexLimit:N0} types";
    }

    /// <summary>
    /// Objects grouped by type, optionally filtered by a search term matched against the type
    /// name or the hexadecimal address. Rows: group id, name, size, retained size, object count.
    /// </summary>
    [JSExport("typeGroups")]
    public static string TypeGroups(string? search)
    {
        var heap = Snapshot;
        var graph = heap.MemoryGraph;
        var nodeStorage = graph.AllocNodeStorage();
        var typeStorage = graph.AllocTypeNodeStorage();
        var byType = new Dictionary<NodeTypeIndex, TypeGroup>();
        string? term = string.IsNullOrWhiteSpace(search) ? null : search.Trim();

        groups = new();
        for (NodeIndex nodeIndex = 0; nodeIndex < graph.NodeIndexLimit; nodeIndex++)
        {
            var node = graph.GetNode(nodeIndex, nodeStorage);
            if (node.Size <= 0)
                continue;

            if (!byType.TryGetValue(node.TypeIndex, out var group))
            {
                group = new TypeGroup(graph.GetType(node.TypeIndex, typeStorage).Name);
                byType.Add(node.TypeIndex, group);
            }

            if (term is not null &&
                !group.Name.Contains(term, StringComparison.OrdinalIgnoreCase) &&
                !graph.GetAddress(nodeIndex).ToString("x", CultureInfo.InvariantCulture).Contains(term, StringComparison.OrdinalIgnoreCase))
                continue;

            if (group.Nodes.Count == 0)
                groups.Add(group);
            group.Size += (ulong)node.Size;
            group.RetainedSize += heap.GetRetainedSize(nodeIndex);
            group.Nodes.Add(nodeIndex);
        }

        var sb = new StringBuilder();
        for (int i = 0; i < groups.Count; i++)
        {
            var group = groups[i];
            sb.Append(i).Append('\t');
            AppendName(sb, group.Name).Append('\t')
                .Append(group.Size).Append('\t')
                .Append(group.RetainedSize).Append('\t')
                .Append(group.Nodes.Count).Append('\n');
        }
        return sb.ToString();
    }

    /// <summary>The objects of a type group, as <see cref="ObjectChildren"/> rows.</summary>
    [JSExport("groupChildren")]
    public static string GroupChildren(int groupId)
    {
        var heap = Snapshot;
        var sb = new StringBuilder();
        if (groupId >= 0 && groupId < groups.Count)
        {
            var group = groups[groupId];
            var nodeStorage = heap.MemoryGraph.AllocNodeStorage();
            foreach (var nodeIndex in group.Nodes)
                AppendObjectRow(sb, heap, heap.MemoryGraph.GetNode(nodeIndex, nodeStorage), group.Name);
        }
        return sb.ToString();
    }

    /// <summary>
    /// The objects a node references. Rows: node index, name, size, retained size, reference count.
    /// </summary>
    [JSExport("objectChildren")]
    public static string ObjectChildren(int nodeIndex)
    {
        var heap = Snapshot;
        var graph = heap.MemoryGraph;
        var node = graph.GetNode((NodeIndex)nodeIndex, graph.AllocNodeStorage());
        var childStorage = graph.AllocNodeStorage();
        var sb = new StringBuilder();
        for (var child = node.GetFirstChildIndex(); child != NodeIndex.Invalid; child = node.GetNextChildIndex())
        {
            if ((int)child != nodeIndex)
                AppendObjectRow(sb, heap, graph.GetNode(child, childStorage), null);
        }
        return sb.ToString();
    }

    /// <summary>
    /// The objects that reference a node; with <paramref name="includeSelf"/>, the node itself
    /// instead. Rows: node index, name, distance to root, retainer count.
    /// </summary>
    [JSExport("retainers")]
    public static string Retainers(int nodeIndex, bool includeSelf)
    {
        var heap = Snapshot;
        var sb = new StringBuilder();
        if (includeSelf)
        {
            AppendRetainerRow(sb, heap, (NodeIndex)nodeIndex);
            return sb.ToString();
        }

        var refNode = heap.RefGraph.GetNode((NodeIndex)nodeIndex);
        var retainers = new List<NodeIndex>();
        for (var child = refNode.GetFirstChildIndex(); child != NodeIndex.Invalid; child = refNode.GetNextChildIndex())
        {
            if ((int)child != nodeIndex)
                retainers.Add(child);
        }
        // Collected first: AppendRetainerRow walks the reference graph with its own node.
        foreach (var retainer in retainers)
            AppendRetainerRow(sb, heap, retainer);
        return sb.ToString();
    }

    /// <summary>Counters stored in the dump, if any. Rows: name, value.</summary>
    [JSExport("counters")]
    public static string Counters()
    {
        var sb = new StringBuilder();
        if (Snapshot.Counters is { } counters)
        {
            foreach (var counter in counters)
            {
                AppendName(sb, counter.Key).Append('\t')
                    .Append(counter.Value.ToString("R", CultureInfo.InvariantCulture)).Append('\n');
            }
        }
        return sb.ToString();
    }

    private static void AppendObjectRow(StringBuilder sb, HeapSnapshot heap, Node node, string? typeName)
    {
        var graph = heap.MemoryGraph;
        sb.Append((int)node.Index).Append('\t');
        AppendObjectName(sb, heap, node.Index, typeName ?? graph.GetType(node.TypeIndex, graph.AllocTypeNodeStorage()).Name).Append('\t')
            .Append(node.Size).Append('\t')
            .Append(heap.GetRetainedSize(node.Index)).Append('\t')
            .Append(node.ChildCount).Append('\n');
    }

    private static void AppendRetainerRow(StringBuilder sb, HeapSnapshot heap, NodeIndex nodeIndex)
    {
        var graph = heap.MemoryGraph;
        var node = graph.GetNode(nodeIndex, graph.AllocNodeStorage());
        var refNode = heap.RefGraph.GetNode(nodeIndex);
        int retainerCount = 0;
        for (var child = refNode.GetFirstChildIndex(); child != NodeIndex.Invalid; child = refNode.GetNextChildIndex())
            retainerCount++;

        sb.Append((int)nodeIndex).Append('\t');
        AppendObjectName(sb, heap, nodeIndex, graph.GetType(node.TypeIndex, graph.AllocTypeNodeStorage()).Name).Append('\t')
            .Append(heap.GetDepth(nodeIndex)).Append('\t')
            .Append(retainerCount).Append('\n');
    }

    private static StringBuilder AppendObjectName(StringBuilder sb, HeapSnapshot heap, NodeIndex nodeIndex, string typeName)
    {
        AppendName(sb, typeName);
        ulong address = heap.MemoryGraph.GetAddress(nodeIndex);
        if (address > 0)
            sb.Append(" @ ").Append(address.ToString("x", CultureInfo.InvariantCulture));
        return sb;
    }

    private static StringBuilder AppendName(StringBuilder sb, string name)
    {
        foreach (char c in name)
            sb.Append(c is '\t' or '\n' or '\r' ? ' ' : c);
        return sb;
    }

    private static HeapSnapshot Snapshot => snapshot ?? throw new InvalidOperationException("No dump is loaded.");
}
