// The book repository's side of AvailaBooks' shared publish workflow
// (github.com/availabooks/book-ci), and when the author tools add it.

// Where it lives in a book, with forward slashes (as git paths are).
const WORKFLOW_PATH = ".github/workflows/publish.yml";
const SHARED_WORKFLOW = "availabooks/book-ci/.github/workflows/publish.yml";

// `availabooks publish` pushes to manuscript; `availabooks stage` pushes to a
// stage-* branch.
// The first line of every version of the file below, so the tools can tell
// their own older copies (safe to update) from a workflow someone wrote.
const HEADER = "# Publishes this book with AvailaBooks' shared workflow:";

const CALLER_WORKFLOW = `${HEADER}
# https://github.com/availabooks/book-ci
#   manuscript -> availabooks.com/<slug>/         (availabooks publish)
#   stage-*    -> an unlisted *.pages.dev preview (availabooks stage)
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
    uses: ${SHARED_WORKFLOW}@v1
`;

/**
 * What a publish (or, with `staging`, a stage) should do about a branch's
 * workflow file, given its text (null when the branch has none):
 * - { files: {} }: it's fine as it is;
 * - { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } }: add ours in the commit
 *   being pushed. A book with no workflow gets set up by its first publish,
 *   and one with an older copy of ours (it doesn't build stage-* branches)
 *   is updated by it. A stage commit gets ours whenever the branch's doesn't
 *   build stage-* branches (stage-* branches are scratch, so the branch
 *   itself is untouched);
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
  if (!code.includes(SHARED_WORKFLOW)) {
    return {
      error: `${WORKFLOW_PATH} is a workflow that doesn't call ${SHARED_WORKFLOW}, so it wasn't replaced. Replace it with \`availabooks ci setup --force\` (or rename yours), then try again.`,
    };
  }
  if (!code.includes("stage-*") && (staging || text.startsWith(HEADER))) {
    return { files: { [WORKFLOW_PATH]: CALLER_WORKFLOW } };
  }
  return { files: {} };
}

module.exports = { WORKFLOW_PATH, SHARED_WORKFLOW, CALLER_WORKFLOW, planWorkflow };
