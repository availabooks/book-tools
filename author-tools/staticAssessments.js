const fs = require("fs");
const path = require("path");

const { listAssessments } = require("./book");
const { encryptAssessmentDoc } = require("./assessmentCrypto");

/**
 * Builds a book's static assessment files: each assessments/<file>.json is
 * read, encrypted (encryptAssessmentDoc), and written to
 * outDir/assessments/<file> — the same JSON envelope
 * (`{crypt, published, data}`) Blogger used to store as a post's content, so
 * tools/system-files/dev/assessment.js's client-side decrypt logic barely changes. Books
 * with no assessments/ folder just produce zero files (listAssessments
 * already returns [] safely).
 * @param {string} bookDir - Absolute path to the book folder.
 * @param {string} outDir - Absolute path to the book's static-site output dir.
 * @param {(text: string) => void} log - Output sink for progress lines.
 */
async function buildAssessmentFiles(bookDir, outDir, log) {
  const fileNames = listAssessments(bookDir);
  if (fileNames.length === 0) {
    return { fileCount: 0 };
  }

  const assessmentsOutDir = path.join(outDir, "assessments");
  fs.mkdirSync(assessmentsOutDir, { recursive: true });

  for (const fileName of fileNames) {
    const data = JSON.parse(fs.readFileSync(path.join(bookDir, "assessments", fileName), "utf8"));
    const baseName = path.basename(fileName, path.extname(fileName));
    const encrypted = await encryptAssessmentDoc(baseName, data);
    fs.writeFileSync(path.join(assessmentsOutDir, fileName), encrypted, "utf8");
    log(`  Wrote assessments/${fileName}`);
  }

  return { fileCount: fileNames.length };
}

module.exports = {
  buildAssessmentFiles,
};
