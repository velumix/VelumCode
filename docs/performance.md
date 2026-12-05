# Performance

Velum's UI is a single WebView; responsiveness comes from not rendering,
not from rendering faster. The rules the frontend follows:

- **Stream in batches.** Provider text deltas are coalesced over ~90 ms
  before they reach React state (`ChatView` stream buffer); any non-delta
  event flushes first so ordering is exact. Markdown is re-parsed only for
  the block whose text actually changed.
- **Skip offscreen work.** Transcript messages use
  `content-visibility: auto`, so the browser skips layout and paint for
  history outside the viewport. Bot energy orbs draw one static frame at
  rest (`idle`/`done`/`error`) and only animate while
  starting/thinking/working. The turn timer ticks at whole-second cadence.
- **Memoize whole-transcript passes.** Activity grouping is memoized on
  the block list, so composer keystrokes and chrome re-renders don't
  re-walk the conversation.
- **Glass is a budget.** `backdrop-filter` blur is the most expensive
  surface effect in WebView2. The default blur is moderate (14px); lowering
  it further — or turning glass off in Appearance — is the single biggest
  GPU saving on weak machines. User-set blur values are honored exactly.
- **Poll only what's open.** Panels with intervals (bots, remote) exist
  only while open; hidden terminal/chat tabs are `display: none` and draw
  nothing.

When the app feels slow, check in order: number of open tabs with long
transcripts, glass/blur settings, and whether many bots are in a working
state (each animates). Startup cost is dominated by provider CLI warmups,
which run lazily per provider and cache for five minutes.
