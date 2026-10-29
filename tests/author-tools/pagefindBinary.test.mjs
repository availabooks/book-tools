import assert from "node:assert/strict";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { extractFromTgz } = require("../../author-tools/pagefindBinary.js");

// One ustar entry: a 512-byte header (name, octal size, and the prefix field
// for long paths) followed by the data padded to a 512-byte boundary.
function tarEntry(name, data, prefix = "") {
  const header = Buffer.alloc(512);
  header.write(name, 0);
  header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write(prefix, 345);
  const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512);
  data.copy(padded);
  return Buffer.concat([header, padded]);
}

function tgz(...entries) {
  return zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

describe("extractFromTgz", () => {
  it("returns the wanted file, skipping entries before it", () => {
    const binary = Buffer.from("binary contents ".repeat(100));
    const archive = tgz(
      tarEntry("package/package.json", Buffer.from("{}")),
      tarEntry("package/bin/pagefind_extended", binary),
    );
    assert.deepEqual(extractFromTgz(archive, "package/bin/pagefind_extended"), binary);
  });

  it("joins the ustar prefix onto the name", () => {
    const archive = tgz(tarEntry("pagefind_extended.exe", Buffer.from("exe"), "package/bin"));
    assert.equal(extractFromTgz(archive, "package/bin/pagefind_extended.exe").toString(), "exe");
  });

  it("returns undefined when the file isn't there", () => {
    const archive = tgz(tarEntry("package/README.md", Buffer.from("hi")));
    assert.equal(extractFromTgz(archive, "package/bin/pagefind_extended"), undefined);
  });
});
