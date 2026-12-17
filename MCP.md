# Darby Accelerators over local MCP

Use [mcp.mjs](mcp.mjs) to give a local agent access to nine calculations through the Model Context Protocol (MCP). The host launches Node.js 22 or later, passes JSON through standard input and reads JSON from standard output. There are no packages to install. The server opens no network listener, requests no credentials and accepts no shell commands or file paths.

## Start and check

From the repository root, run the subprocess tests and try a two-event count. The input contains three timestamps, two of which fall in the requested interval.

```sh
node --test mcp.test.mjs
node mcp.mjs <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}},"name":"darby_count","arguments":{"times":[1,2,3],"start":1,"end":2}}}
EOF
```

Read `result.structuredContent.count`. It should be 2. A successful result also includes JSON text for hosts that read text content.

To use the tools from an MCP client, choose its stdio transport, set the executable to `node` and supply the absolute path to this checkout's `mcp.mjs` as its single argument. Use a trusted checkout and a minimal environment. The host controls what it sends to this process and what it does with the results. A host that uses a remote model may share inputs or outputs with that service. Start with the synthetic examples and keep private records out of unapproved clients.

## Available calculations

Call `tools/list` for parameter schemas and limits. The same dispatcher is available directly in [agent-tools.mjs](agent-tools.mjs).

| Tool | Example task |
| --- | --- |
| `darby_count` | Count timestamps in a closed interval. |
| `darby_replay` | Reconstruct counts using only records available by each cutoff. |
| `darby_facets` | Count rows with one of several category labels. |
| `darby_envelope` | Select chart points that preserve local peaks and troughs. |
| `darby_region` | Count locations inside a bounding box, including a box across the antimeridian. |
| `darby_pack` | Assign precomputed token lengths to bins and verify the assignment. |
| `darby_prefix` | Estimate token reuse for independent sequences in a single trust domain. |
| `darby_budget` | Choose blocks within a token budget and inspect omissions. |
| `darby_changes` | Pass `{}` for a synthetic comparison with independent verification. Use only declared public data. The result is for human review. Source references are never fetched. |

## Protocol behavior

- **2026-07-28** — Use the [per-request metadata fields](https://modelcontextprotocol.io/specification/2026-07-28/basic#_meta) shown above on every request. A client may call `server/discover` or invoke a method directly. Discovery and listing use a 60-second private cache hint. [Version negotiation](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) is independent of earlier requests.
- **2025-11-25** — Use the [initialization handshake](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle). Send `initialize`, verify the returned version, then send the `notifications/initialized` notification without an ID.
- Both paths support `ping`, `tools/list` and `tools/call`. The entire catalog fits in one page. Each request must have a unique outstanding integer or string ID. Use opaque IDs, since the server returns them to the caller.
- [Tool errors](https://modelcontextprotocol.io/specification/2026-07-28/server/tools#error-handling) appear as `result.isError` for rejected arguments or failed calculations. Check this field before reading results. Malformed protocol messages and unknown tool names receive JSON-RPC errors. Rejected arguments and backend exception details stay out of error text.

A legacy example follows. In an interactive client wait for the first response before sending the notification.

```jsonl
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","clientInfo":{"name":"example","version":"1.0"},"capabilities":{}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"darby_pack","arguments":{"lengths":[6,4],"capacity":10}}}
```

## Operating limits

[Stdio framing](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio) uses one UTF-8 JSON-RPC message per line. Close standard input to finish queued work and exit. Diagnostics use standard error. The subprocess tests cover both protocol versions, all nine calculations, invalid messages, cancellation and overload behavior.

| Limit | Behavior |
| --- | --- |
| 1 MiB per input line | Excess bytes are discarded through the next newline. The next message can still run. |
| 4 MiB per response | Includes both text and structured JSON. Use smaller inputs if the response would exceed this limit. |
| 8 pending messages | Calls execute in arrival order. Reading pauses when the queue fills or the writer is blocked. |
| 120 recognized tool calls per rolling minute per process | Subsequent tool calls return an error until capacity becomes available. Discovery and ping remain available. |
| Request IDs | Safe integers or strings of up to 256 UTF-16 code units. |

`notifications/cancelled` suppresses a queued call or an unsent reply once the server receives it. Running synchronous computations may complete before cancellation is read. The server does not interrupt an already running worker job. A host that requires an absolute deadline should enforce its own timeout on the subprocess.

## Additional planning options

Both local transports accept these arguments. Tool schemas on the running server specify the full limits.

- For `darby_pack`, try `{"lengths":[6,6,6],"capacity":10,"certificate":{"capacity":10,"steps":[[0,0],[6,1]]}}`. Check `bounds.optimal` and `bounds.lowerBound`. Omit the certificate to use the quick bounds alone. [Proof and limits](PROOF.md).
- For `darby_prefix`, try `{"sequences":[[1,2],[1,3],[2,3],[2,4]],"pool":{"workers":2}}`. Compare `pool.peak`, `pool.total` and `pool.extra`. Optional pool fields are `order` and `metric`. The parent result describes the single-worker plan. [Worker assumptions](LANES.md).

Neither call launches an optimizer or a model worker. Use synthetic token IDs while evaluating a client.
