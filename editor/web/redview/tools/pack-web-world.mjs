// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { jsonBlocks } from "./json-blocks.mjs";

const [input, folder, offline] = process.argv.slice(2);
if (!input || !folder) {
    console.error("Usage: node tools/pack-web-world.mjs terrain.json web-output-folder [offline-map.html]");
    process.exit(2);
}

const target = resolve(folder);
const [world, page, ...scripts] = await Promise.all([
    readFile(input), readFile(new URL("../world.html", import.meta.url), "utf8"),
    ...["workshop.css", "world-daylight.js", "world-scenery.js", "world-map.js"]
        .map(async name => [name, await readFile(new URL(`../${name}`, import.meta.url))])
]);
const parse = bytes => JSON.parse(bytes.toString("utf8"));
const bytes = world[0] === 0xef && world[1] === 0xbb && world[2] === 0xbf ? world.subarray(3) : world;
const fields = new Map(jsonBlocks(bytes));
if (parse(fields.get("format") ?? Buffer.from("null")) !== "redview-world-1") throw new Error("Expected redview-world-1 data.");

const revision = createHash("sha256").update("redview-stream-2").update(world).update(page);
for (const [name, script] of scripts) revision.update(name).update(script);
if (offline) {
    const hash = createHash("sha256");
    for await (const block of createReadStream(offline)) hash.update(block);
    revision.update(hash.digest());
}
const release = revision.digest("hex").slice(0, 32);
const version = join(target, "releases", release);
const compressed = promisify(gzip);
const objects = new Set();
await Promise.all([mkdir(join(version, "mesh"), { recursive: true }), mkdir(join(version, "texture"), { recursive: true })]);

async function asset(directory, extension, content) {
    const digest = createHash("sha256").update(content).digest("hex").slice(0, 32);
    const path = `${directory}/${digest}.${extension}`;
    if (!objects.has(path)) {
        objects.add(path);
        await writeFile(join(version, path), content);
    }
    return path;
}

const heights = Buffer.from(parse(fields.get("heights")), "base64");
fields.delete("heights");
const heightTiles = parse(fields.get("tiles"));
const heightStride = 129 ** 2 * 2;
const baseSize = Math.min(1024, Math.max(...heightTiles.map(tile => tile[2])));
if (heights.length !== heightTiles.length * heightStride) throw new Error("The map has incomplete terrain heights.");
const sectors = new Map(), baseTiles = [], baseHeights = [];
const keepOpenings = parse(fields.get("zeroHeightHoles") ?? Buffer.from("false"));
for (const [index, [x, z, size]] of heightTiles.entries()) {
    const grid = heights.subarray(index * heightStride, (index + 1) * heightStride);
    let opening = false;
    if (keepOpenings) for (let offset = 0; offset < grid.length && !opening; offset += 2) opening = grid.readUInt16LE(offset) === 0;
    if (size >= baseSize || opening) {
        baseTiles.push(index);
        baseHeights.push(grid);
        continue;
    }
    const sx = Math.floor(x / 1024) * 1024, sz = Math.floor(z / 1024) * 1024, key = `${sx}/${sz}`;
    if (!sectors.has(key)) sectors.set(key, { x: sx, z: sz, tiles: [], grids: [] });
    const sector = sectors.get(key);
    sector.tiles.push(index);
    sector.grids.push(grid);
}
await mkdir(join(version, "height"), { recursive: true });
const sectorFiles = [];
for (const { x, z, tiles, grids } of sectors.values()) {
    const file = await asset("height", "gz", await compressed(Buffer.concat(grids)));
    sectorFiles.push({ x, z, tiles, file });
}
fields.set("heightIndex", Buffer.from(JSON.stringify({ baseTiles, sectorFiles })));

const scenery = fields.get("scenery");
if (scenery?.[0] === 123) {
    const catalogue = new Map(jsonBlocks(scenery));
    const models = [];
    for (const [, raw] of jsonBlocks(catalogue.get("models"))) {
        const model = parse(raw);
        // Water remains small and is needed when finding the reflection plane.
        if (model.group !== "Water") {
            for (const level of model.lods) for (const part of level.parts) {
                const vertices = Buffer.from(part.vertexData, "base64");
                const indices = Buffer.from(part.indexData, "base64");
                const stride = (part.line ? 28 : 20) + (part.vertexNormals ? 8 : 0);
                if (vertices.length !== part.vertices * stride || indices.length !== part.indices * part.indexBytes) {
                    throw new Error(`Invalid mesh in ${model.name ?? model.group}.`);
                }
                part.meshFile = await asset("mesh", "bin", Buffer.concat([vertices, indices]));
                delete part.vertexData;
                delete part.indexData;
            }
        }
        models.push(model);
    }
    const textures = Object.create(null), prefix = "data:image/png;base64,";
    for (const [key, raw] of jsonBlocks(catalogue.get("textures"))) {
        const image = parse(raw);
        if (typeof image !== "string" || !image.startsWith(prefix)) throw new Error(`Invalid texture ${key}.`);
        textures[key] = await asset("texture", "png", Buffer.from(image.slice(prefix.length), "base64"));
    }
    catalogue.set("models", Buffer.from(JSON.stringify(models)));
    catalogue.set("textures", Buffer.from(JSON.stringify(textures)));
    fields.set("scenery", object(catalogue));
    if (models.some(model => model.group === "Roads") && fields.has("roads")) fields.delete("roadMeshes");
}
if (fields.has("sky")) {
    const sky = parse(fields.get("sky"));
    const embedded = "data:image/png;base64,";
    if (sky?.panorama?.startsWith(embedded)) {
        sky.panorama = await asset("texture", "png", Buffer.from(sky.panorama.slice(embedded.length), "base64"));
    }
    // The global panorama is shared. Districts only use lighting and haze.
    for (const profile of Object.values(sky?.regions ?? {})) if (profile) delete profile.panorama;
    fields.set("sky", Buffer.from(JSON.stringify(sky)));
}

function object(values) {
    return Buffer.from(`{${[...values].map(([key, value]) => `${JSON.stringify(key)}:${value.toString("utf8")}`).join(",")}}`);
}

const [mapArchive, heightArchive] = await Promise.all([compressed(object(fields)), compressed(Buffer.concat(baseHeights))]);
await Promise.all([
    writeFile(join(version, "catalogue.json.gz"), mapArchive),
    writeFile(join(version, "heights.bin.gz"), heightArchive),
    ...scripts.map(([name, script]) => writeFile(join(version, name), script))
]);
if (offline) await copyFile(offline, join(version, "redview-offline.html"));

let entry = page.replace("</head>", '<meta name="redview-map-manifest" content="map-release.json">\n</head>');
for (const [name] of scripts) entry = entry.replace(`="${name}"`, `="releases/${release}/${name}"`);
if (offline) entry = entry.replace('<div class="header-actions">', '<div class="header-actions">' +
    `<a class="button" href="releases/${release}/redview-offline.html" download>Download offline map</a>`);
async function replace(name, content) {
    const staging = join(target, `.${name}.${process.pid}.part`);
    await writeFile(staging, content);
    await rename(staging, join(target, name));
}
await replace("map-release.json", JSON.stringify({ release }));
await replace("index.html", entry);
console.log(JSON.stringify({ release, files: objects.size, firstLoadBytes: mapArchive.length + heightArchive.length, entry: join(target, "index.html") }));
