import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { describe, it } from "node:test"

import { bundle, outFile } from "../../scripts/build.js"

const file = outFile("knowledge-check")

// The bundle is committed, so a change to src/ without a rebuild (or a hand edit of the
// generated file) must fail here.
describe("generated bundle", () => {
    it("matches what src/ builds to", async () => {
        const files = await bundle("knowledge-check", false)
        const js = files.find((item) => item.path.endsWith("knowledge-check.js"))
        assert.equal(readFileSync(file, "utf8"), js.text,
            "system-files/dev/knowledge-check.js is stale. Run `npm run build` in tools/modules.")
        assert.equal(readFileSync(`${file}.map`, "utf8"), js.mapText,
            "system-files/dev/knowledge-check.js.map is stale. Run `npm run build` in tools/modules.")
    })

    it("starts with the do-not-edit banner", () => {
        assert.match(readFileSync(file, "utf8").slice(0, 300), /GENERATED from tools\/modules\/knowledge-check\. Do not edit/)
    })
})
