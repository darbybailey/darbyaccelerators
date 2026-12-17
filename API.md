# Local HTTP API

Use the API when a separate local process needs to discover and call the accelerators. It shares the catalog and input validation in [agent-tools.mjs](agent-tools.mjs). Each call supplies its own data. The server keeps no dataset between calls, makes no remote requests and writes no request logs or data files.

## Start a private session

Use Node.js 22 or newer. In a private terminal, run this command.

```sh
node api.mjs
```

The terminal shows a loopback URL with a temporary port and an authorization header for this session. Keep both private. Paste the credential only into a trusted local client. Avoid putting it in a URL, shell history, repository, transcript or screenshot. The CLI refuses options and redirected input or output. Stop it with Ctrl+C. A new session uses a new random credential.

The server binds only to `127.0.0.1` on an OS-selected port. Use that exact IP and port. There is no public binding option. This is plain HTTP for trusted local clients. Anyone who obtains the credential on the same machine can invoke the available tools while the server runs. Do not forward the port or place the service behind a proxy. On shared machines, prefer calling the modules directly. The browser application works independently.

## Endpoints

Both routes require `Authorization: Bearer <session-token>`. Use HTTP/1.1, an exact Host header including the session port and no query string.

| Request | Successful response |
| --- | --- |
| `GET /tools` with no body | `{"tools":[…]}` containing each tool's name, description and input schema |
| `POST /call` with the two fields below | `{"result":…}` containing the selected tool's JSON output |

For a count of two timestamps in a closed interval, send the following JSON body to `/call`.

```json
{"name":"darby_count","arguments":{"times":[1,2,3],"start":1,"end":2}}
```

The expected result is `{"result":{"count":2}}`. For delayed observations, try `darby_replay` with the columns and cutoffs described in [ASOF.md](ASOF.md). A tool's schema can impose smaller limits than the transport allows.

## Try it from a second terminal

This optional Python 3 example talks directly to the loopback port. Enter the port printed by the running server, then paste only the token after the word Bearer into the hidden prompt.

```python
from getpass import getpass
from http.client import HTTPConnection
import json

port = int(input("Session port "))
token = getpass("Session token ")
headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json"}
body = json.dumps({"name": "darby_count", "arguments": {"times": [1, 2, 3], "start": 1, "end": 2}})
client = HTTPConnection("127.0.0.1", port, timeout=10)
try:
    client.request("POST", "/call", body=body, headers=headers)
    response = client.getresponse()
    print(response.status, json.loads(response.read()))
finally:
    client.close()
```

## Limits and failure behavior

- POST requests need an explicit byte length and UTF-8 `application/json`. An optional `charset=utf-8` is accepted. The request body and response body are each capped at 1 MiB. Compression, chunked transfer encoding and Expect handshakes are rejected.
- At most four requests can be in progress, with a 16-connection limit and one request per connection. Header and request read timeouts are five and ten seconds respectively. These timers do not interrupt CPU work already running.
- Requests bearing Origin, Referer, Sec-Fetch-Site or forwarding headers are rejected. There is no CORS permission. Use a native local client.
- Application errors return a fixed `{"error":"code"}` envelope. Check the HTTP status for missing or invalid credentials (401), disallowed client (403), unknown route or tool (404), size limit (413), media type (415), rejected tool input or execution (422) and busy server (429). Protocol errors and excess connections may close the socket.
- Successful outputs can include data supplied to a tool. Protect results and logs in your own client. Error envelopes exclude the original inputs, authorization header and exception text.

The [packing proof and worker options](MCP.md#additional-planning-options) are also available in the HTTP request’s `arguments` field.

## Embedded use and tests

Importing [api.mjs](api.mjs) is inert. Calling `await startApi()` returns `{url, token, close}` without printing the credential. Always `await close()` in a finally block. For repeated queries against one dataset, construct an index once in the calling process to avoid request parsing and repeated construction.

```sh
node --test api.test.mjs
```

The integration suite uses temporary loopback listeners, synthetic rows and fresh session credentials. It covers isolation between sessions, shutdown, origin and host checks, limits, input rejection, backpressure and CLI output redirection.
