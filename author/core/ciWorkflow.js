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

// The beta: a push to the book's `beta` branch builds it into the repo's own
// GitHub Pages site (<owner>.github.io/<repo>/), with narration from the
// `audio` branch served from the same site. Its first line tells our copies
// apart from a workflow someone wrote.
const BETA_WORKFLOW_PATH = ".github/workflows/beta.yml";
const BETA_HEADER = "# Builds this book's beta on GitHub Pages when the beta branch changes.";

const BETA_WORKFLOW = `${BETA_HEADER}
# The beta is the book's public early-access edition and the place to check
# changes before they reach availabooks.org (which publishes manuscript; see
# publish.yml). Narration comes from the audio branch and is served from the
# same site. Needs, once per repository:
#   - Settings > Pages > Source: "GitHub Actions";
#   - Settings > Environments > github-pages > Deployment branches: add "beta".
name: Beta on GitHub Pages

on:
  push:
    branches: [beta]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

# One deploy at a time; a queued run always ships the latest beta.
concurrency:
  group: pages
  cancel-in-progress: false

env:
  PANDOC_VERSION: "3.14"
  PANDOC_CROSSREF_VERSION: "v0.3.26b" # built with pandoc 3.14; keep the two in step

jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v7
        with:
          path: checkout
          persist-credentials: false

      # ci-build wants the book in books/<appSlug>, with the clip cache and system files
      # beside it in local/ (tools/author/core/book.js outputRootFor).
      - name: Lay out the book
        run: |
          slug=$(jq -r .appSlug checkout/config.json)
          mkdir books && mv checkout "books/$slug"
          echo "SLUG=$slug" >> "$GITHUB_ENV"

      - name: Check out book-tools
        uses: actions/checkout@v7
        with:
          repository: availabooks/book-tools
          path: tools
          persist-credentials: false

      - name: Check out the narration clips
        run: |
          mkdir -p local/audio-cache
          repo="https://x-access-token:\${{ github.token }}@github.com/\${{ github.repository }}"
          if git ls-remote --exit-code --heads "$repo" audio >/dev/null; then
            git clone --quiet --depth 1 --branch audio "$repo" "local/audio-cache/$SLUG"
          else
            echo "No audio branch; the beta has no narration."
          fi
          ln -s ../tools/system-files/dev local/dev
          ln -s ../tools/system-files/stable local/stable

      - uses: actions/setup-node@v7
        with:
          node-version: "24"
          cache: npm
          cache-dependency-path: |
            tools/author/core/package-lock.json
            tools/author/cli/package-lock.json

      - name: Install pandoc and pandoc-crossref
        run: |
          curl -sSfL -o pandoc.deb "https://github.com/jgm/pandoc/releases/download/\${PANDOC_VERSION}/pandoc-\${PANDOC_VERSION}-1-amd64.deb"
          sudo dpkg -i pandoc.deb
          curl -sSfL "https://github.com/lierdakil/pandoc-crossref/releases/download/\${PANDOC_CROSSREF_VERSION}/pandoc-crossref-Linux-X64.tar.xz" | sudo tar -xJ -C /usr/local/bin pandoc-crossref

      - name: Install the author tools
        run: |
          npm ci --prefix tools/author/core
          npm ci --prefix tools/author/cli

      - name: Build
        run: |
          node tools/author/cli/bin/availabooks.js ci-build --book "books/$SLUG" --out dist --audio pages --beta
          rm -f dist/_redirects
          touch dist/.nojekyll
          size=$(du -sm dist | cut -f1)
          echo "Site is \${size} MB"
          if [ "$size" -gt 1000 ]; then echo "::error::GitHub Pages sites must stay under 1 GB"; exit 1; fi

      - uses: actions/upload-pages-artifact@v5
        with:
          path: dist

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v5
`;

/**
 * The state of a book's beta workflow, given its text (null when there is
 * none): "missing"; "ok" (our current copy); "outdated" (an older copy of
 * ours, safe to replace); or "other" (a workflow someone wrote, left alone).
 * @param {string | null} text
 * @returns {"missing" | "ok" | "outdated" | "other"}
 */
function betaWorkflowState(text) {
  if (text === null) return "missing";
  const normalized = text.replace(/\r\n/g, "\n");
  if (normalized === BETA_WORKFLOW) return "ok";
  return normalized.startsWith(BETA_HEADER) ? "outdated" : "other";
}

module.exports = {
  WORKFLOW_PATH,
  SITE_REPOSITORY,
  CALLER_WORKFLOW,
  planWorkflow,
  BETA_WORKFLOW_PATH,
  BETA_WORKFLOW,
  betaWorkflowState,
};
