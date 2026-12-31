# Read pages from several local workers

Use a pool when multiple trusted tasks need public text or a local test fixture. It accepts a URL and returns plain text. For Markdown, use the regular read command. For clicks, forms and signed-in sessions, use a browser automation tool.

Build from this checkout with `npm ci`. Node 20 or newer is required. Install Chrome locally for pages that need rendering.

## Try a local burst

From the repository root on macOS or Linux, run the following command after building.

```sh
node examples/parallel-reads.mjs 24 6
```

The example launches a separate CLI process per request. Each process reads one of the local test pages. The script checks the value loaded by JavaScript and counts calls to the local data endpoint. Both waves start a new reader. The second wave enables duplicate sharing. Clients that arrive after a read completes trigger a new fetch. The example uses no LLM or external site. Timing varies with local load and run order.

## Separate processes on macOS and Linux

Start a reader and keep it running.

```sh
node dist/cli.js share -j 4 -d
```

The first line on stdout is a socket path. Give it to workers on the same account. Each worker can run the following command with that path in `READER_SOCKET`.

```sh
node dist/cli.js via "$READER_SOCKET" https://example.org/
```

The client prints text to stdout. Check its exit status before trusting the output. An unknown HTTP status, an HTTP error or an uncertain snapshot sets a failure exit status even if some text is available. The socket server drains on SIGINT or SIGTERM, removes its socket and closes Chrome.

## One process with standard input

Send one JSON object per line. Use a unique string or number as the ID and include an absolute HTTP or HTTPS URL. Responses may arrive out of order. Close stdin to drain the queue.

```sh
node dist/cli.js pool -j 2 <<'REQUESTS'
{"id":"a","url":"https://example.org/"}
{"id":"b","url":"https://example.com/"}
REQUESTS
```

Success returns an object with `id` and `result`. The latter contains `url`, `finalUrl`, `status`, `title`, `text`, `tier` and `state`. Inspect the HTTP status and check the content you need. A failed operation returns `id` and `error`. Malformed input has a null ID.

## Options and limits

* `-j N` limits active reads, including HTTP. The default is 4. Valid values range from 1 through 32. The library rejects a new job if 256 reads are already waiting. This is a concurrency limit. Large responses and pages can still use substantial memory.
* `-d` joins simultaneous reads of the same normalized URL, including its query and fragment. All callers receive the same result. Once that read finishes, another request starts a new read. Leave this off when independent observations matter.
* `-b` sends every read through Chrome. The default path tries HTTP, looks for a short page with scripts or inline data requests, and may fall back to Chrome. HTTP extraction does not execute scripts or apply stylesheets. A page can still be incomplete, especially if external scripts replace server-rendered text.

Chrome starts lazily. Each render uses a separate temporary browser context and closes it after reading. A pool remembers up to 256 recently rendered URLs and timing hints in memory. Hints describe a minimum text length and, when available, a resource path associated with an update. The pool does not replay a previous page body. A late update can still arrive after the observation window.

| State | Meaning |
| --- | --- |
| static | The HTTP response supplied the text. |
| observed | Chrome saw text settle without a prior hint. |
| matched | Chrome saw the previous readiness conditions again. |
| changed | The hint did not match but the text settled. |
| uncertain | The observation budget ran out with unstable text or outstanding requests. |

## Embedded use

```js
import { ReaderPool } from "./dist/index.js";

const pool = new ReaderPool({ concurrency: 4, coalesce: true });
try {
  const page = await pool.read("https://example.org/");
  if (page.status === 200 && page.state !== "uncertain") {
    console.log(page.text);
  }
} finally {
  await pool.close();
}
```

Use `shareReader(options)` and `readShared(path, url)` for the socket protocol. The owner returns `path` and an async `close()` method. Keep the owner alive until all clients have finished.

## Trust boundary

Run a pool only for trusted local clients with the same permissions. Its Unix socket lives in a private temporary directory. The reader can reach localhost and private network addresses available to the owner. Never expose it as a public URL fetcher. Avoid sensitive URLs and treat all returned content as untrusted. Browser contexts isolate ordinary site storage. They share the browser process and its failure modes.
