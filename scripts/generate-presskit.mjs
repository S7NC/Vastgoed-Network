import { createWriteStream } from "node:fs";
import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { finished } from "node:stream/promises";
import { ZipArchive } from "archiver";

const root = new URL("../", import.meta.url);
const sources = [
  ["assets/presskit/MISSION.md", "MISSION.md"],
  ["assets/presskit/README.md", "README.md"],
  [
    "assets/images/copperplate/vastgoed-net-dark-ink.svg",
    "copperplate/vastgoed-net-dark-ink.svg",
  ],
  [
    "assets/images/copperplate/vastgoed-net-light-ink.svg",
    "copperplate/vastgoed-net-light-ink.svg",
  ],
];

// Validate all inputs before replacing the downloadable archive.
await Promise.all(sources.map(([source]) => access(new URL(source, root))));
const destination = new URL("assets/presskit/vastgoed-net-presskit.zip", root);
const output = createWriteStream(destination);
const complete = finished(output);
const archive = new ZipArchive({ zlib: { level: 9 } });
archive.on("error", (error) => output.destroy(error));
archive.on("warning", (error) => output.destroy(error));
archive.pipe(output);
for (const [source, name] of sources) {
  archive.file(fileURLToPath(new URL(source, root)), {
    name,
    date: new Date("2000-01-01T00:00:00Z"),
  });
}
await Promise.all([archive.finalize(), complete]);
console.log(`Created ${fileURLToPath(destination)}`);
