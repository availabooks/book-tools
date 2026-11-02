import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

import { bundle, outFile } from "../scripts/build.js"

// The bundle is committed, so a change to src/ without a rebuild (or a hand edit of the
// generated file) must fail here.
describe("generated bundle", () => {
    it("matches what src/ builds to", async () => {
        const files = await bundle(false)
        const js = files.find((file) => file.path.endsWith("knowledge-check.js"))
        const map = files.find((file) => file.path.endsWith("knowledge-check.js.map"))
        assert.equal(readFileSync(outFile, "utf8"), js.text,
            "system-files/dev/knowledge-check.js is stale. Run `npm run build` in tools/modules/knowledge-check.")
        assert.equal(readFileSync(`${outFile}.map`, "utf8"), map.text,
            "system-files/dev/knowledge-check.js.map is stale. Run `npm run build` in tools/modules/knowledge-check.")
    })

    it("starts with the do-not-edit banner", () => {
        assert.match(readFileSync(outFile, "utf8").slice(0, 200), /GENERATED from tools\/modules\/knowledge-check\. Do not edit/)
    })
})
