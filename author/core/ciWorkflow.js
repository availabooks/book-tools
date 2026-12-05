// The book repository's publish workflow, and when the author tools add it.
//
//   manuscript -> asks github.com/availabooks/site to redeploy availabooks.org,
//                 which builds every listed book from its manuscript branch.
//   stage-*    -> AvailaBooks' shared preview workflow (github.com/availabooks/book-ci)
//                 builds an unlisted *.pages.dev preview.

// Where it lives in a book, with forward slashes (as git paths are).
const WORKFLOW_PATH = ".github/workflows/publish.yml";
const SHARED_WORKFLOW = "availabooks/book-ci/.github/workflows/publish.yml";
const SITE_REPOSITORY = "availabooks/site";
const SITE_DISPATCH = `repos/${SITE_REPOSITORY}/dispatches`;

// `availabooks publish` pushes to manuscript; `availabooks stage` pushes to a
// stage-* branch.
// The first line of the file below. Older copies of ours start with one of
// OLDER_HEADERS, so the tools can tell their own copies (safe to update) from
// a workflow someone wrote.
const HEADER = "# Publishes this book to availabooks.org, and stages previews of it.";
const OLDER_HEADERS = [
  "# Publishes this book with AvailaBooks' shared workflow:",
  "# Asks availabooks.org to rebuild when the manuscript changes.",
];

const CALLER_WORKFLOW = `${HEADER}
#   manuscript -> availabooks.org/<slug>/ (availabooks publish). The site,
#                 github.com/${SITE_REPOSITORY}, builds the book from manuscript once
#                 it's listed in the site's catalog.json.
#   stage-*    -> an unlisted *.pages.dev preview (availabooks stage), built by
#                 https://github.com/availabooks/book-ci
# Needs the SITE_DISPATCH_TOKEN repository secret: a token that can trigger
# github.com/${SITE_REPOSITORY}.
name: Publish

on:
  push:
    branches: [manuscript, "stage-*"]
  workflow_dispatch:

concurrency:
  group: publish-\${{ github.ref }}
  cancel-in-progress: true

permissions:
  contents: read
  id-token: write

jobs:
  publish:
    if: github.ref == 'refs/heads/manuscript'
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - name: Ask availabooks.org to rebuild
        env:
          GH_TOKEN: \${{ secrets.SITE_DISPATCH_TOKEN }}
        run: |
          gh api ${SITE_DISPATCH} \\
            -f event_type=book-published \\
            -F "client_payload[repository]=\${{ github.repository }}" \\
            -F "client_payload[sha]=\${{ github.sha }}"

  stage:
    if: startsWith(github.ref, 'refs/heads/stage-')
    uses: ${SHARED_WORKFLOW}@v1
`;

/**
 * What a publish (or, with `staging`, a stage) should do about a branch's
 * workflow file, given its text (null when the branch has none):
 * - { files: {} }: it's fine as it is;
 * - { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } }: add ours in the commit
 *   being pushed. A book with no workflow gets set up by its first publish,
 *   and an older copy of ours is updated: one that doesn't ask the site to
 *   rebuild (it would publish through book-ci, which availabooks.org no
 *   longer uses), or, for a stage, one that doesn't build stage-* branches
 *   (stage-* branches are scratch, so the branch itself is untouched);
 * - { error }: the file is someone else's workflow, which isn't overwritten.
 * @param {string | null} text
 * @param {boolean} staging
 * @returns {{ files: Record<string, string> } | { error: string }}
 */
function planWorkflow(text, staging) {
  if (text === null) {
    return { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  }
  // What the workflow does, not what its comments say (ours mention stage-*).
  const code = text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  const ours =
    [HEADER, ...OLDER_HEADERS].some((header) => text.startsWith(header)) ||
    code.includes(SHARED_WORKFLOW) ||
    code.includes(SITE_DISPATCH);
  if (!ours) {
    return {
      error: `${WORKFLOW_PATH} is a workflow AvailaBooks didn't write, so it wasn't replaced. Replace it with \`availabooks ci setup --force\` (or rename yours), then try again.`,
    };
  }
  const publishes = code.includes(SITE_DISPATCH);
  const stages = code.includes("stage-*") && code.includes(SHARED_WORKFLOW);
  if (!publishes || (staging && !stages)) {
    return { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  }
  return { files: {} };
}

module.exports = { WORKFLOW_PATH, SHARED_WORKFLOW, SITE_REPOSITORY, CALLER_WORKFLOW, planWorkflow };
