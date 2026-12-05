# Shared with the Availabooks app

Files the Availabooks app's authoring connector (availabooks/app, `src/authoring/book-tools.ts`)
reads from this repository's `main` branch through the AvailaBooks Authoring GitHub App. They
are not published anywhere: `system-files/dev`, `system-files/stable` and the writing guide are what availabooks.org serves,
and this folder isn't part of it. A change here reaches the connector within an hour of merging
(it caches what it reads).

- `new-book.json`: a new book's starter files, generated from `author/core/bookScaffold.js` by
  `node author/core/scripts/write-new-book-template.js` (a test fails while it's out of date).
- `components.json`: the interactive components a chapter can use, for AI authors. The
  `availabooks components` command builds it into the CLI.

Only book-tools developers edit these.
