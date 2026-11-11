#!/usr/bin/env node
// Prints new random skill ids for a book's skills.yaml: three characters, a
// lowercase letter then two lowercase letters or digits, never one already in
// the book's skills.yaml, reserved, or used as a class anywhere in the repo
// (see tools/author/core/skills.js).
//
//   node tools/new-skill-id.mjs <book> [count]
//   node tools/new-skill-id.mjs <book> [count] --append    also adds stub entries to skills.yaml

import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const { SKILLS_FILE, loadSkills, classesInRepo, newSkillIds } = require(path.join(repoRoot, "tools", "author", "core", "skills.js"))

const args = process.argv.slice(2)
const append = args.includes("--append")
const [book, countArg] = args.filter((arg) => !arg.startsWith("--"))
if (!book) {
  console.error("Usage: node tools/new-skill-id.mjs <book> [count] [--append]")
  process.exit(1)
}
const bookDir = path.join(repoRoot, "books", book)
if (!fs.existsSync(bookDir)) {
  console.error(`No book folder at ${bookDir}`)
  process.exit(1)
}
const count = Number(countArg || 1)

const skills = loadSkills(bookDir)
const taken = new Set([...classesInRepo(repoRoot), ...(skills ? skills.catalog.skills.map((skill) => skill.id) : [])])
const ids = newSkillIds(taken, count)
console.log(ids.join("\n"))

if (append) {
  const file = path.join(bookDir, SKILLS_FILE)
  if (!fs.existsSync(file)) {
    console.error(`No ${SKILLS_FILE} in ${bookDir} to append to.`)
    process.exit(1)
  }
  const old = fs.readFileSync(file, "utf8")
  const stubs = ids.map((id) => `  - id: ${id}\n    text: TODO\n`).join("")
  fs.writeFileSync(file, old.replace(/\n*$/, "\n") + stubs)
  console.error(`Added ${ids.length} stub(s) to ${path.relative(repoRoot, file)}`)
}
