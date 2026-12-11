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
    an item. While a form is open, back/forward still closes and
    reopens it, and the history entry reopens an item only when its
    sheet, row and name all still match the current list.
-   Google sign-in restricted to the owner's account, plus temporary
    access links (one month) issued by the owner, the same scheme as
    the alarm, health and tweet admin sites.
-   Writes go through the everything-i-own-gas admin API (doPost), which
    verifies the ID token or share token before touching the sheet.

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
