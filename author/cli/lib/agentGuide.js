// The text of `availabooks agent-guide`: how an AI agent should use the CLI.
// Lives in code (not a .md file) so it travels inside the single-file bundle.
// Keep it in step with the commands: tests/author/cli.test.mjs checks that
// every command it names exists.
module.exports = `# Working on a book with the availabooks CLI

For how to write chapters (callouts, figures, links), run \`availabooks guide\`. For the interactive
components a chapter can use (quizzes, code editors, simulators), run \`availabooks components\`.
This document is about the workflow.

## Set up once

1. \`availabooks doctor\` checks node, pandoc, pandoc-crossref, git, edge-tts,
   sign-in, and the book (including whether GitHub can publish it), with a fix
   for each problem. edge-tts is only for \`audio\`.
2. Sign in (below).
3. Read the book's own instructions with \`availabooks instructions --print\`.
   Where they disagree with \`availabooks guide\`, the book's win.

## Signing in

\`availabooks login --no-wait --json\` prints a URL and returns at once. Open the
URL in a browser on the same machine and sign in with an AvailaBooks account
(email and password; Google sign-in is not accepted), then run
\`availabooks whoami\`: it succeeds once you're signed in and fails until then
(sign-in finishes in the background within 5 minutes). The session is saved.

If the browser isn't on this machine (a cloud agent, a server, SSH), run
\`availabooks login --device --no-wait\` instead. It prints a short code and an
address (app.availabooks.org/cli/activate) and returns at once: show both to
the user, who opens the address on any device, signs in and approves the code.
Then \`availabooks whoami\` succeeds (the code lasts 10 minutes).

In a git-backed book each author edits on their own draft branch
(draft-<first>-<last>), so most commands need to know who you are.

## The editing loop

Edit files under chapters/, assessments/, images/, and config.json, then:

1. \`availabooks check\` lints for mistakes that build without error but leave a
   broken page: bad links, dangling figure references, stray "# H1", chapters
   missing from config.json, config ids that match no file. Fix everything it
   reports. \`check <chapter>\` limits it to one chapter; \`--no-render\` is faster.
2. \`availabooks render <chapter>\` shows the chapter as a reader will see it,
   as plain text (\`--html\` for HTML). It's fast and needs no sign-in.
3. Repeat until \`check\` is clean.

Commands that change the book switch you to your own draft branch first:
- \`chapter add <name> --title "..."\` creates a chapter and lists it in config.json;
  \`chapter list\` shows chapters and where config.json lists them.
- \`image add <file>\`, \`image list\`, \`image delete <name> --yes\`.
- \`assessment new --title "..."\`, \`assessment list\`, \`assessment show <file>\`.
- \`info show|set|unset|hero\` reads and changes config.json (title, authors, versions).
- \`dictionary add <word>\`, \`instructions [--print]\`.

## Show your work: a local preview

Previews run on this machine; nothing goes online until the manuscript is
published. After meaningful changes, build and serve the book and give the
user the URL. It needs pandoc and pandoc-crossref.

1. \`availabooks build\` builds the whole site (every chapter, the table of
   contents, assessments, the search index) into <repo>/local/.
   For a git-backed book it builds your own draft by default;
   \`--branch manuscript\` builds the shared manuscript (what \`publish\` would
   ship), \`--branch draft-<name>\` a co-author's.
2. \`availabooks serve --detach --json\` serves that build at
   \`http://127.0.0.1:<port>/...\` and returns the URL and the server's pid. Give
   the same \`--branch\` you built. \`serve\` doesn't rebuild: after more edits, run
   \`build\` again and reload the page.

If the user can't open a browser on this machine, \`render\` shows each chapter
as text.

## Sharing your work with co-authors

Your edits stay on your draft branch until you share them:
- \`availabooks draft save\` commits and pushes your draft to GitHub.
- \`availabooks draft merge\` saves, then merges your draft into the shared
  manuscript. If your changes collide with someone else's it stops and changes
  nothing, naming the chapters. Re-run with \`--on-conflict draft\` to keep your
  text or \`--on-conflict manuscript\` to keep the shared text for those files.
- \`availabooks draft list\` shows the manuscript and every saved draft.
- \`availabooks draft discard --yes\` throws away uncommitted work.

## Publish: production (availabooks.org/<slug>)

\`availabooks publish\` saves your draft and merges it into the shared
manuscript (\`draft merge\`), then pushes the manuscript to GitHub, which asks
availabooks.org to rebuild. It prints the live URL; the page updates a few
minutes later. Chapter interviews go out with it. On a merge conflict it stops
and publishes nothing; add \`--on-conflict draft|manuscript\`. A book appears on
availabooks.org only once it's listed in github.com/availabooks/site's
catalog.json (an AvailaBooks admin adds it).

The usual path:
1. \`availabooks check\` is clean.
2. The user has seen it in a local preview (\`build --branch manuscript\` then
   \`serve --branch manuscript\` shows exactly what will ship).
3. \`availabooks publish\`.

\`publish --skip-draft\` publishes the manuscript as it is, without your draft,
and lists the draft changes it left out.
\`availabooks publish-interviews\` publishes just the interviews/ files.

\`publish\` needs the book in its GitHub repository; a book with no git repo can
only \`build\` and \`serve\` locally.

## Audio (optional)

\`audio\` narrates the deployed pages with edge-tts, in this order:
1. \`audio enable\`, then \`publish\` so the pages get audio ids.
2. \`audio voices\` lists the choices; \`audio voices set --heading <v> --body <v>\`.
3. \`audio generate [chapter]\` narrates what's missing (\`--mode all\` redoes
   everything) on the published site by default, or on a local build with
   \`--site <url>\` (the URL \`serve\` prints). \`audio list|delete|regenerate <chapter>\`
   handle single clips.
A book with several versions needs \`--version <v>\` on these.

## Other

- \`access list|add <email>|remove <email>\` controls who may publish the book.
- \`add <repo>\` clones a book into ./books/; \`init --title "..."\` sets up a
  brand-new empty repo; \`admin ...\` is for superusers.

## When something fails

- Exit code 4: you're not signed in. Sign in, then retry.
- Exit code 2: the command was used wrong; run \`availabooks <command> --help\`.
- Exit code 3 from \`check\`: fix the listed lines. From \`draft merge\` or
  \`publish\`: choose \`--on-conflict\`.
- pandoc-crossref errors: run \`availabooks doctor\`; it must match pandoc's version.
`;
