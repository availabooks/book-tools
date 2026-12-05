// The book repository's publish workflow, and when the author tools add it.
// A push to manuscript asks github.com/availabooks/site to redeploy
// availabooks.org, which builds every listed book from its manuscript branch.
// (Online staging of other branches was retired: authors preview locally.)

// Where it lives in a book, with forward slashes (as git paths are).
const WORKFLOW_PATH = ".github/workflows/publish.yml";
const SITE_REPOSITORY = "availabooks/site";
const SITE_DISPATCH = `repos/${SITE_REPOSITORY}/dispatches`;
// What older copies of ours called to publish, before availabooks.org was built by the site.
const OLD_SHARED_WORKFLOW = "availabooks/book-ci/.github/workflows/publish.yml";

// The first line of the file below. Older copies of ours start with one of
// OLDER_HEADERS, so the tools can tell their own copies (safe to update) from
// a workflow someone wrote.
const HEADER = "# Publishes this book to availabooks.org when the manuscript changes.";
const OLDER_HEADERS = [
  "# Publishes this book with AvailaBooks' shared workflow:",
  "# Asks availabooks.org to rebuild when the manuscript changes.",
  "# Publishes this book to availabooks.org, and stages previews of it.",
];

const CALLER_WORKFLOW = `${HEADER}
# The site (github.com/${SITE_REPOSITORY}) builds this book from its manuscript
# branch and serves it at availabooks.org/<appSlug>/ once it's listed in the
# site's catalog.json. Needs the SITE_DISPATCH_TOKEN repository secret: a token
# that can trigger github.com/${SITE_REPOSITORY}.
name: Publish

on:
  push:
    branches: [manuscript]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  publish:
    runs-on: ubuntu-latest
    steps:
      - name: Ask availabooks.org to rebuild
        env:
          GH_TOKEN: \${{ secrets.SITE_DISPATCH_TOKEN }}
        run: |
          gh api ${SITE_DISPATCH} \\
            -f event_type=book-published \\
            -F "client_payload[repository]=\${{ github.repository }}" \\
            -F "client_payload[sha]=\${{ github.sha }}"
`;

/**
 * What a publish should do about the manuscript's workflow file, given its
 * text (null when the branch has none):
 * - { files: {} }: it's fine as it is;
 * - { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } }: add ours in the commit
 *   being pushed. A book with no workflow gets set up by its first publish,
 *   and an older copy of ours that doesn't ask the site to rebuild (it
 *   published through book-ci, which availabooks.org no longer uses) is
 *   updated by it;
 * - { error }: the file is someone else's workflow, which isn't overwritten.
 * @param {string | null} text
 * @returns {{ files: Record<string, string> } | { error: string }}
 */
function planWorkflow(text) {
  if (text === null) {
    return { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  }
  // What the workflow does, not what its comments say.
  const code = text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const ours =
    [HEADER, ...OLDER_HEADERS].some((header) => text.startsWith(header)) ||
    code.includes(OLD_SHARED_WORKFLOW) ||
    code.includes(SITE_DISPATCH);
  if (!ours) {
    return {
      error: `${WORKFLOW_PATH} is a workflow AvailaBooks didn't write, so it wasn't replaced. Replace it with \`availabooks ci setup --force\` (or rename yours), then try again.`,
    };
  }
  if (!code.includes(SITE_DISPATCH)) {
    return { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  }
  return { files: {} };
}

module.exports = { WORKFLOW_PATH, SITE_REPOSITORY, CALLER_WORKFLOW, planWorkflow };
