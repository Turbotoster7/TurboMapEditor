// SPDX-License-Identifier: GPL-3.0-only
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, readFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";

const [directory, output] = process.argv.slice(2);
if (!directory || !output || !/\.redview$/i.test(output)) {
    console.error("Usage: node tools/pack-map-file.mjs exported-map-folder output.redview");
    process.exit(2);
}

const manifest = JSON.parse(await readFile(join(directory, "map-release.json"), "utf8"));
if (typeof manifest?.release !== "string" || !/^[a-f0-9]{32}$/.test(manifest.release)) {
    throw new Error("The map release is invalid.");
}
const release = join(directory, "releases", manifest.release);
const catalogue = JSON.parse(gunzipSync(await readFile(join(release, "catalogue.json.gz"))));
if (catalogue.format !== "redview-world-1" || !Array.isArray(catalogue.heightIndex?.sectorFiles)) {
    throw new Error("The map catalogue is invalid.");
}

const coreFiles = ["catalogue.json.gz", "heights.bin.gz"];
const assets = new Map();
function addAsset(path, pattern, label, expectedBytes) {
    if (typeof path !== "string" || !pattern.test(path)) throw new Error(`Invalid asset for ${label}.`);
    const prior = assets.get(path);
    if (prior && prior.expectedBytes !== expectedBytes) throw new Error(`Conflicting mesh lengths for ${path}.`);
    assets.set(path, { label, expectedBytes });
}
for (const sector of catalogue.heightIndex.sectorFiles) {
    addAsset(sector.file, /^height\/[a-f0-9]{32}\.gz$/, `terrain sector ${sector.x}, ${sector.z}`);
}
const textures = catalogue.scenery?.textures ?? {};
function addImage(path, label) {
    if (typeof path === "string" && path.startsWith("data:image/png;base64,")) return;
    addAsset(path, /^texture\/[a-f0-9]{32}\.png$/, label);
}
function checkTexture(key, label) {
    if (key && !Object.hasOwn(textures, key)) throw new Error(`Missing texture ${key} in ${label}.`);
}
for (const [key, path] of Object.entries(textures)) addImage(path, `texture ${key}`);
if (catalogue.sky?.panorama) addImage(catalogue.sky.panorama, "sky panorama");
for (const key of Object.values(catalogue.scenery?.ground?.layers ?? {})) checkTexture(key, "the ground materials");
checkTexture(catalogue.scenery?.waterNoise, "the water material");
for (const model of catalogue.scenery?.models ?? []) {
    for (const level of model.lods) for (const part of level.parts) {
        for (const key of [part.texture, part.normal, part.opacity, part.smoothness, part.line, part.detail]) {
            checkTexture(key, model.name);
        }
        if (!part.meshFile) continue; // Small water meshes can remain in the catalogue.
        const stride = (part.line ? 28 : 20) + (part.vertexNormals ? 8 : 0);
        if (!Number.isSafeInteger(part.vertices) || part.vertices < 1 || !Number.isSafeInteger(part.indices) ||
            part.indices < 3 || part.indices % 3 || ![2, 4].includes(part.indexBytes)) {
            throw new Error(`Invalid mesh counts in ${model.name}.`);
        }
        const bytes = part.vertices * stride + part.indices * part.indexBytes;
        addAsset(part.meshFile, /^mesh\/[a-f0-9]{32}\.bin$/, model.name, bytes);
    }
}
const paths = [...coreFiles, ...[...assets.keys()].sort()];
if (paths.length > 65535) throw new Error("The map has too many package entries.");

const index = [];
let size = 0;
for (const path of paths) {
    const { label, expectedBytes } = assets.get(path) ?? {};
    const file = await stat(join(release, path)).catch(error => {
        if (error.code !== "ENOENT") throw error;
        throw new Error(`Missing map asset ${path}${label ? ` for ${label}` : ""}.`);
    });
    if (!file.isFile() || file.size < 1 || (expectedBytes != null && file.size !== expectedBytes)) {
        throw new Error(`Invalid map asset length for ${path}${label ? ` (${label})` : ""}.`);
    }
    index.push([path, file.size]);
    size += file.size;
}

const indexBytes = Buffer.from(JSON.stringify(index));
const header = Buffer.alloc(12);
header.write("RVWMAP01");
header.writeUInt32LE(indexBytes.length, 8);
if (header.length + indexBytes.length > 4 * 1024 ** 2) throw new Error("The map package index is too large.");

async function* packageBytes() {
    yield header;
    yield indexBytes;
    for (const [path, expected] of index) {
        let actual = 0;
        for await (const block of createReadStream(join(release, path))) {
            actual += block.length;
            yield block;
        }
        if (actual !== expected) throw new Error(`Map asset changed during packaging: ${path}.`);
    }
}

const target = resolve(output);
const temporary = `${target}.${randomUUID()}.part`;
try {
    await pipeline(Readable.from(packageBytes()), createWriteStream(temporary, { flags: "wx" }));
    // Publish the completed file without replacing an existing export.
    await link(temporary, target);
} finally {
    await rm(temporary, { force: true });
}
console.log(`${target} (${paths.length} assets, ${size + indexBytes.length + header.length} bytes)`);
