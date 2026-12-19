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

The page registers [WebMCP](https://developer.chrome.com/docs/ai/webmcp)
tools so an AI agent in the browser can read and edit the list without
clicking through it (`src/webmcp.js`, `src/webmcpTools.js`). They
work only after sign-in (or with a share link). Every tool call makes
a fresh authenticated read from the API, never the page's cache alone,
so the server checks the session or share link each time (a link
revoked on the server gets `{ error }`); the page's own cache is left
as it is.
After logout, an expired owner session or an expired share link
(including one that ran out on the clock) every tool returns
`{ error }`, and the read cache is dropped so no earlier rows are
served.
WebMCP is a Chrome origin trial: it needs the Chrome flag or an
origin-trial token, and in other browsers nothing changes.

Read tools never write anything:

| Tool | Returns |
| --- | --- |
| `get_belongings_summary` | Per sheet: item count, tidy-up flagged count and the sum of price × unit, plus the genres in use |
| `list_belongings` | Items filtered by sheet, genre, text or tidy-up flag, with paging (limit 20, max 100) |
| `get_belonging` | One item by sheet and row: comment, product link, ROOM link and image link |

Write tools do what the page does, with the same everything-i-own-gas
actions (`create_item`, `update_item`, `delete_item`, `set_flag`):

| Tool | Does |
| --- | --- |
| `add_belonging` | Adds an item to a sheet (not ROOM): title, genre (one in use), price, unit, comment, product and image links |
| `update_belonging` | Changes the given fields of one item (not ROOM); the rest stay as they are |
| `delete_belonging` | Deletes one item (not ROOM). It cannot be undone, so it needs `confirm: true` (the page asks too) and is marked `destructiveHint` |
| `set_belonging_flag` | Sets or clears the tidy-up flag (整理対象) on any sheet, ROOM included |

A write tool takes the session epoch when it starts and sends its
request only while that is still the page's session, the session is
active and it is the one saved on this device (the owner session in
localStorage, or the share token in the page's `#share=` link). It
checks again when the response arrives: after a logout, another share
link, or an expired session it writes nothing, or, if the request was
already out, returns `{ error }` without refreshing the screen.
Row-keyed writes first read the sheet fresh and need the row's
current title (`expected_title`), because spreadsheet rows shift when a
row above is deleted; they also wait while the page re-reads a sheet
after a delete, or while an item of that sheet is open in the edit
form. After a write the page refreshes the list the way it does after
the same action on screen. The public list is published as a blog
article, so the add, update and delete descriptions say that a change
may become visible to other people. Issuing or revoking the temporary
access link stays on the page only.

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
