const crypto = require("node:crypto");
const fs = require("fs");
const path = require("path");

const { listAssessments } = require("./book");

const ID_CHARS = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Per-assessmentType shape: the plain empty scaffold for a new assignment,
 * and which of that scaffold's own fields also become blog labels at publish
 * time (mirrors assessments.js's assessmentPostLabels, which reads
 * data.labels to know which fields' values to add as labels). Add an entry
 * here for each future assessmentType (e.g. a quiz engine).
 */
const ASSESSMENT_TYPES = {
  sql: {
    labelFields: ["schema", "assessmentType"],
    defaultData: () => ({
      title: "",
      text: "",
      assessmentType: "sql",
      schema: "",
      scoreVisibility: ["student", "professor"],
      tasks: [],
      labels: ["schema", "assessmentType"],
    }),
  },
};

/**
 * Random 4-char alphanumeric id, same charset/length as a book's own bookId
 * (config.json). Only needs to be unique within the current book.
 */
function randomId() {
  const bytes = crypto.randomBytes(4);
  let id = "";
  for (let i = 0; i < 4; i += 1) {
    id += ID_CHARS[bytes[i] % ID_CHARS.length];
  }
  return id;
}

/**
 * Generates a new assignment id guaranteed not to collide with an existing
 * assessment file in this book.
 * @param {string} bookDir - Absolute path to the book folder.
 */
function generateAssessmentId(bookDir) {
  const existing = new Set(listAssessments(bookDir).map((name) => path.basename(name, path.extname(name))));
  let id = randomId();
  while (existing.has(id)) {
    id = randomId();
  }
  return id;
}

/**
 * Writes an assessment file, first stamping labels from the type spec
 * (authors never hand-edit which fields are labels).
 * @param {string} bookDir
 * @param {string} fileName - e.g. "a1b2.json".
 * @param {object} data
 * @returns {object} The data as written.
 */
function saveAssessment(bookDir, fileName, data) {
  const type = ASSESSMENT_TYPES[data.assessmentType] || ASSESSMENT_TYPES.sql;
  const stamped = { ...data, labels: type.labelFields };
  const filePath = path.join(bookDir, "assessments", fileName);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(stamped, null, 2), "utf8");
  return stamped;
}

/**
 * Creates a new, empty assessment of `assessmentType` with a fresh id.
 * @param {string} bookDir
 * @param {{ title?: string, assessmentType?: string }} [options]
 * @returns {{ fileName: string, data: object }}
 */
function createAssessment(bookDir, { title = "", assessmentType = "sql" } = {}) {
  const type = ASSESSMENT_TYPES[assessmentType];
  if (!type) {
    throw new Error(`Unknown assessment type '${assessmentType}'. Known: ${Object.keys(ASSESSMENT_TYPES).join(", ")}.`);
  }
  const fileName = `${generateAssessmentId(bookDir)}.json`;
  const data = saveAssessment(bookDir, fileName, { ...type.defaultData(), title });
  return { fileName, data };
}

module.exports = { ASSESSMENT_TYPES, generateAssessmentId, saveAssessment, createAssessment };
