// Muse simulator: a practice phone for Hire Your First Agent, driven by the
// chapter tutor. Source of the system file tools/system-files/dev/muse-simulator.js.
//
// A chapter imports it with `_$_import: muse-simulator` and places
//
//     ::: {.simulator #simulator-first-five-minutes setup="first-five-minutes"}
//     **Simulator: First Five Minutes.** Send a first message and visit each tab.
//     :::
//
// A `::: {.tutor target="#simulator-first-five-minutes"}` lesson after it can
// `script` what Muse follows, then `do` the next line of that script.
import { defineMuseSimulator } from "./engine.js"
import { start } from "./mount.js"

defineMuseSimulator()

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start)
} else {
    start()
}
