# A Minimalist's List of Stuff

[![Node.js CI](https://github.com/freddiefujiwara/everything-i-own-admin/actions/workflows/node.js.yml/badge.svg)](https://github.com/freddiefujiwara/everything-i-own-admin/actions/workflows/node.js.yml)

[Live Demo](https://freddiefujiwara.com/everything-i-own-admin/)

This is the private admin site for a minimalist's list of belongings.
It manages the hand-edited sheets (workman, variety, others and
subscriptions) of the "List of stuff" spreadsheet; the public list
itself is published as a blog article. The room sheet is rewritten
by the Rakuten ROOM sync and is not editable here.

## Features

-   List, create, edit and delete items and subscriptions per sheet.
    The genre is picked from a dropdown of the genres in use, and a
    subscription amount is entered yearly or monthly while the
    sheet's formulas derive the other side and the ratio.
-   Every list-level view is a URL: the selected sheet, the tidy-up
    filter, the create form and the share tab all live in the path,
    so views can be bookmarked, shared, reloaded and reached with
    the browser's back/forward buttons. Editing stays inside the
    app: the spreadsheet has no stable item ID and row numbers
    shift, so no persistent per-item URL is written and an old
    /edit/... link falls back to the sheet's list without opening
    an item. Editing is session-only: opening a form adds no
    history entry and no item state, so back/forward and reload
    always resolve to a non-item view without restoring an edit.
-   Google sign-in restricted to the owner's account, plus temporary
    access links (one month) issued by the owner, the same scheme as
    the alarm, health and tweet admin sites.
-   Writes go through the everything-i-own-gas admin API (doPost), which
    verifies the ID token or share token before touching the sheet.

## WebMCP Tools for AI Agents

The page registers read-only [WebMCP](https://developer.chrome.com/docs/ai/webmcp)
tools so an AI agent in the browser can read the list without
clicking through it (`src/webmcp.js`, `src/webmcpTools.js`). They
work only after sign-in (or with a share link) and never write
anything. Every tool call makes a fresh authenticated read from the
API, never the page's cache alone, so the server checks the session or
share link each time (a link revoked on the server gets `{ error }`);
the page's own cache is left as it is.
After logout, an expired owner session or an expired share link
(including one that ran out on the clock) every tool returns
`{ error }`, and the read cache is dropped so no earlier rows are
served.
WebMCP is a Chrome origin trial: it needs the Chrome flag or an
origin-trial token, and in other browsers nothing changes.

| Tool | Returns |
| --- | --- |
| `get_belongings_summary` | Per sheet: item count, tidy-up flagged count and the sum of price × unit, plus the genres in use |
| `list_belongings` | Items filtered by sheet, genre, text or tidy-up flag, with paging (limit 20, max 100) |
| `get_belonging` | One item by sheet and row: comment, product link, ROOM link and image link |

## Tech Stack

-   [Vue.js 3](https://vuejs.org/)
-   [Vite](https://vitejs.dev/)
-   [Vitest](https://vitest.dev/)

## Commands

### Setup

Installs the project's dependencies.

```bash
npm install
```

### Development

Starts the local development server.

```bash
npm run serve
```

### Testing

Runs the unit tests using Vitest.

```bash
npm test
```

Generates a test coverage report. 100% coverage is required.

```bash
npm run coverage
```

### Build

Builds the project for production. The output files will be in the `dist` directory.

```bash
npm run build
```
