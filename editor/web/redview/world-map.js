// SPDX-License-Identifier: GPL-3.0-only
"use strict";

(() => {
    const element = (id) => document.getElementById(id);
    let timeOfDay = 720, timePlayback = 0;
    const landmarkLabels = {
        cloverleaf: "Cloverleaf", gullwing: "Gullwing", grandPeak: "Grand Peak", lastStallion: "Last Stallion"
    };
    const canvas = element("viewport");
    const allowedBudgets = [64, 128, 256, 512, 1024, 2048, 3072, 4096, 6144];
    const allowedAdapters = ["default", "high-performance", "low-power"];
    let preference = {};
    try { preference = JSON.parse(localStorage.getItem("redview-world-graphics")) ?? {}; } catch {}
    const query = new URLSearchParams(location.hash.slice(1));
    const editorPreview = query.get("mapsim") === "1" && window.parent !== window;
    if (editorPreview) {
        document.body.classList.add("editor-preview");
        canvas.parentElement.append(element("error"));
    }
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
        element("wind").checked = false;
        element("motion").checked = false;
    }
    let budget = Number(query.get("budget") ?? preference.budget);
    if (!allowedBudgets.includes(budget)) budget = 256;
    let adapter = query.get("adapter") ?? preference.adapter;
    if (!allowedAdapters.includes(adapter)) adapter = "high-performance";
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: adapter });
    if (!gl) {
        element("error").textContent = "This map needs WebGL 2.";
        if (editorPreview) window.parent.postMessage({ type: "mapsim-error", graphics: true }, location.origin);
        return;
    }
    const [maxViewportWidth, maxViewportHeight] = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxRenderbuffer = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);

    const samples = 129;
    const halfFov = Math.tan(75 * Math.PI / 360);
    const divisions = 32;
    const stride = divisions + 1;
    const terrainIndexCount = divisions ** 2 * 6;
    const bytesPerMiB = 1024 ** 2;
    const terrainCache = bufferCache();
    const roadCache = bufferCache();
    let map;
    let roadTexture;
    let roadTextureBytes = 0;
    let previousRoadDisplay;
    let scenery;
    let previewProject, previewRevision, previewBounds = [], previewMatched = [], editorMove;
    let previewObjects = [];
    let previewInstances = [];
    let previewSelected = [];
    const sendEditor = (type, data) => window.parent.postMessage({ type, project: previewProject, revision: previewRevision, ...data }, location.origin);
    let previewHighlight = new Set();
    let ground;
    let lighting;
    let postEffects;
    let spray;
    let pathTexture;
    let pathBytes = 0;
    let pathProjection;
    let reflectionTarget;
    let holeTexture;
    const pathResolution = 1024;
    const pathProjectionBytes = pathResolution ** 2 * 4;
    const maxHoleTiles = 32;
    let pendingFrame = 0;
    let drag;
    let loadGeneration = 0;
    let motionTimer;
    const camera = { x: 0, z: 0, extent: 1, yaw: 0, pitch: 0.74, top: true };

    const mapProjection = `
        ${worldSunProjection}
        uniform vec3 focus, right, up, outward;
        uniform vec2 extent, perspectiveScale;
        uniform float depthRange, eyeDistance, nearPlane, farPlane;
        vec4 projectWorld(vec3 position) {
            if (sunPass) return vec4(sunCoordinates(position), 1.0);
            vec3 relative = position - focus;
            vec2 xy = vec2(dot(relative, right), dot(relative, up));
            float towardEye = dot(relative, outward);
            if (eyeDistance == 0.0) return vec4(xy / extent, -towardEye / depthRange, 1.0);
            float depth = eyeDistance - towardEye;
            float z = ((farPlane + nearPlane) * depth - 2.0 * farPlane * nearPlane) / (farPlane - nearPlane);
            return vec4(xy / perspectiveScale, z, depth);
        }`;
    const vertexSource = `#version 300 es
        layout(location = 0) in vec3 position;
        layout(location = 1) in vec2 terrainSlope;
        ${mapProjection}
        uniform vec2 tileOrigin;
        uniform float tileSize;
        out vec3 world;
        out vec2 tileUv;
        out vec3 terrainNormal;
        void main() {
            world = position;
            tileUv = (position.xz - tileOrigin) / tileSize;
            terrainNormal = normalize(vec3(-terrainSlope.x, 1.0, -terrainSlope.y));
            gl_Position = projectWorld(position);
        }`;

    const fragmentSource = `#version 300 es
        precision highp float;
        uniform sampler2D roads;
        uniform sampler2D pathFootprints;
        uniform sampler2D pathColour;
        uniform sampler2D terrainMask;
        uniform sampler2D fieldMask;
        uniform sampler2D grassCover;
        uniform vec4 fieldBounds;
        uniform bool hasFieldMask, hasGrassCover;
        uniform float grassLayer;
        uniform bool showRoads, showTiles;
        uniform bool showPaths, hasPathFootprints, hasTerrainMask, hasSnowCover;
        uniform vec2 mapOrigin;
        uniform float mapSize;
        uniform bool roadMesh;
        uniform vec2 roadFocus;
        uniform float roadMeshRadius, pathProjectionExtent;
        uniform vec3 footprintColour;
        uniform highp sampler2DArray groundLayers;
        uniform bool hasGroundMaterials;
        uniform sampler2D groundRegions;
        uniform float materialBlend;
        uniform int holeTileCount;
        uniform bool terrainMayHaveHoles;
        uniform vec3 holeTiles[${maxHoleTiles}];
        uniform highp sampler2DArray holeMasks;
        uniform int portalCount;
        uniform bool reflectionPass;
        uniform float reflectionHeight;
        ${worldPortalClipping}
        ${worldSunLighting}
        in vec3 world;
        in vec2 tileUv;
        in vec3 terrainNormal;
        out vec4 outputColour;
        bool insideTerrainOpening(vec2 point) {
            for (int i = 0; i < holeTileCount; ++i) {
                vec2 tile = (point - holeTiles[i].xy) / holeTiles[i].z;
                if (any(lessThan(tile, vec2(0.0))) || any(greaterThan(tile, vec2(1.0)))) continue;
                vec2 uv = (tile * ${samples - 1}.0 + 0.5) / ${samples}.0;
                if (texture(holeMasks, vec3(uv, float(i))).r >= 0.5) return true;
            }
            return false;
        }
        bool insideAnyPortal(vec3 position) {
            // Keep the approach shoulder outside the arch. Native terrain
            // holes still remove the ground inside the tunnel.
            for (int i = 0; i < portalCount; i++) if (insidePortal(i, position, -0.08, 1.0)) return true;
            return false;
        }
        vec3 slopeTexture(vec3 point, vec3 normal, float layer) {
            vec3 weights = pow(abs(normal), vec3(4.0));
            weights /= dot(weights, vec3(1.0));
            return texture(groundLayers, vec3(point.zy, layer)).rgb * weights.x
                + texture(groundLayers, vec3(point.xz, layer)).rgb * weights.y
                + texture(groundLayers, vec3(point.xy, layer)).rgb * weights.z;
        }
        vec3 groundSurface(vec2 metres, float layer, float span) {
            vec2 rotated = mat2(0.8, 0.6, -0.6, 0.8) * metres;
            vec3 close = texture(groundLayers, vec3(metres / span, layer)).rgb;
            vec3 broad = texture(groundLayers, vec3(rotated / (span * 2.27), layer)).rgb;
            float pixelMetres = max(length(dFdx(metres)), length(dFdy(metres)));
            return mix(close, broad, mix(0.30, 0.73, smoothstep(0.4, 8.0, pixelMetres)));
        }
        vec3 groundAverage(float layer) {
            return textureLod(groundLayers, vec3(0.5, 0.5, layer), 12.0).rgb;
        }
        void main() {
            if (reflectionPass && world.y < reflectionHeight) discard;
            if (!roadMesh && terrainMayHaveHoles && (insideTerrainOpening(world.xz) || insideAnyPortal(world))) discard;
            if (sunPass) {
                outputColour = vec4(1.0);
                return;
            }
            float roadDistance = distance(world.xz, roadFocus);
            if (roadMesh) {
                vec3 normal = normalize(cross(dFdx(world), dFdy(world)));
                if (roadDistance >= roadMeshRadius) discard;
                if (normal.y < 0.0) normal = -normal;
                outputColour = vec4(shadeDaylight(vec3(0.29, 0.26, 0.21), normal, world), 1.0);
                return;
            }
            vec3 normal = normalize(terrainNormal);
            vec3 low = vec3(0.25, 0.43, 0.37);
            vec3 middle = vec3(0.53, 0.52, 0.37);
            vec3 high = vec3(0.73, 0.69, 0.58);
            vec3 ground = mix(low, middle, smoothstep(5.0, 510.0, world.y));
            ground = mix(ground, high, smoothstep(440.0, 970.0, world.y));
            vec2 mapUv = (world.xz - mapOrigin) / mapSize;
            float grass = hasGrassCover ? min(0.82, texture(grassCover, mapUv).r * 1.55)
                * smoothstep(0.45, 0.8, normal.y) : 0.0;
            float cliff = 1.0 - smoothstep(0.38, 0.77, normal.y);
            float snowCover = hasSnowCover ? texture(terrainMask, mapUv).a * (1.0 - 0.92 * cliff) : 0.0;
            ground = mix(ground, vec3(0.37, 0.49, 0.31), grass);
            if (hasGroundMaterials) {
                vec3 district = texture(groundRegions, mapUv).rgb;
                float rural = max(0.0, 1.0 - district.r - district.g - district.b);
                float detail = materialBlend * (1.0 - smoothstep(1200.0, 4400.0, roadDistance));
                vec3 desert = mix(groundAverage(0.0), groundAverage(1.0), cliff);
                vec3 forest = mix(groundAverage(2.0), groundAverage(3.0), cliff);
                vec3 village = groundAverage(4.0);
                vec3 alpine = groundAverage(5.0);
                vec3 snow = groundAverage(6.0);
                vec3 grassColour = groundAverage(grassLayer);
                if (detail > 0.0) {
                    desert = mix(desert, mix(groundSurface(world.xz, 0.0, 12.0), slopeTexture(world / 12.0, normal, 1.0), cliff), detail);
                    forest = mix(forest, mix(groundSurface(world.xz, 2.0, 12.0), slopeTexture(world / 12.0, normal, 3.0), cliff), detail);
                    village = mix(village, groundSurface(world.xz, 4.0, 12.0), detail);
                    alpine = mix(alpine, slopeTexture(world / 12.0, normal, 5.0), detail);
                    snow = mix(snow, groundSurface(world.xz, 6.0, 12.0), detail);
                    if (grass > 0.0) grassColour = mix(grassColour, groundSurface(world.xz, grassLayer, 10.0), detail);
                }
                village = mix(village, forest, cliff * 0.62);
                alpine = mix(alpine, snow, smoothstep(950.0, 1320.0, world.y) * (1.0 - 0.8 * cliff));
                vec3 stock = desert * district.r + forest * district.g + alpine * district.b + village * rural;
                stock = mix(mix(stock, grassColour, grass), snow, snowCover);
                // Slow colour variation breaks up the repeated close-detail tile
                // without painting over the authored district or snow masks.
                float variation = sin(world.x * 0.026 + sin(world.z * 0.011))
                    * sin(world.z * 0.019 - world.x * 0.007);
                stock *= 1.0 + 0.065 * variation;
                if (hasTerrainMask) {
                    vec3 nativeMask = texture(terrainMask, mapUv).rgb;
                    float white = min(nativeMask.r, min(nativeMask.g, nativeMask.b));
                    float variation = max(nativeMask.r, max(nativeMask.g, nativeMask.b)) - white;
                    stock *= 0.90 + 0.18 * variation + 0.06 * white;
                }
                if (hasFieldMask) {
                    vec2 fieldUv = (world.xz - fieldBounds.xy) / fieldBounds.zw;
                    if (all(greaterThanEqual(fieldUv, vec2(0.0))) && all(lessThanEqual(fieldUv, vec2(1.0)))) {
                        float field = texture(fieldMask, fieldUv).r;
                        vec3 grass = texture(groundLayers, vec3(world.xz / 7.0, 8.0)).rgb;
                        vec3 furrows = texture(groundLayers, vec3(world.xz / 14.0, 7.0)).rgb;
                        stock = mix(stock, mix(grass, furrows, 0.53), field);
                    }
                }
                ground = stock;
            }
            if (showPaths) {
                float fromFocus = max(abs(world.x - roadFocus.x), abs(world.z - roadFocus.y));
                float nearWeight = pathProjectionExtent > 0.0
                    ? 1.0 - smoothstep(0.88 * pathProjectionExtent, pathProjectionExtent, fromFocus) : 0.0;
                vec4 path = vec4(0.0);
                if (nearWeight > 0.0) {
                    vec2 uv = (world.xz - roadFocus) / (2.0 * pathProjectionExtent) + 0.5;
                    // The projection buffer stores premultiplied colour over transparent pixels.
                    vec4 decal = texture(pathColour, uv);
                    if (snowCover > 0.0 && decal.a > 0.0) {
                        // Preserve track detail as the path takes on the surrounding snow colour.
                        float track = clamp(dot(decal.rgb / decal.a, vec3(0.2126, 0.7152, 0.0722)) * 2.2, 0.55, 1.0);
                        vec3 snow = hasGroundMaterials ? groundSurface(world.xz, 6.0, 8.0) : vec3(0.82, 0.85, 0.87);
                        vec3 packedSnow = snow * track * decal.a;
                        decal.rgb = mix(decal.rgb, packedSnow, 0.72 * snowCover);
                    }
                    path = decal * nearWeight;
                }
                if (hasPathFootprints && nearWeight < 1.0) {
                    float coverage = min(0.63, sqrt(texture(pathFootprints, mapUv).r)) * (1.0 - nearWeight);
                    vec3 colour = mix(vec3(0.76, 0.54, 0.34), vec3(0.76, 0.79, 0.81), snowCover);
                    path += vec4(colour * coverage, coverage);
                }
                ground = ground * (1.0 - path.a) + path.rgb;
            }
            ground = shadeDaylight(ground, normal, world);
            ground = mix(ground, vec3(0.17, 0.31, 0.34), 1.0 - smoothstep(0.0, 7.0, world.y));
            if (showRoads && roadDistance >= roadMeshRadius) {
                vec2 uv = (world.xz - mapOrigin) / mapSize;
                float mask = pow(texture(roads, uv).r, 0.52);
                ground = mix(ground, footprintColour, min(0.95, mask * 1.14));
            }
            if (showTiles) {
                vec2 distanceToEdge = min(tileUv, 1.0 - tileUv) / max(fwidth(tileUv), vec2(0.00001));
                ground = mix(vec3(0.33, 0.90, 1.0), ground, smoothstep(0.0, 1.6, min(distanceToEdge.x, distanceToEdge.y)));
            }
            outputColour = vec4(ground, 1.0);
        }`;

    function shader(type, source) {
        const result = gl.createShader(type);
        gl.shaderSource(result, source);
        gl.compileShader(result);
        if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(result));
        return result;
    }

    function makeProgram(vertexCode = vertexSource, fragmentCode = fragmentSource) {
        const result = gl.createProgram();
        const vertex = shader(gl.VERTEX_SHADER, vertexCode);
        const fragment = shader(gl.FRAGMENT_SHADER, fragmentCode);
        gl.attachShader(result, vertex);
        gl.attachShader(result, fragment);
        gl.linkProgram(result);
        gl.deleteShader(vertex);
        gl.deleteShader(fragment);
        if (!gl.getProgramParameter(result, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(result));
        return result;
    }

    // The ring covers exposed seams between terrain resolutions. Equal grids
    // share their edge samples and need no extra wall.
    const perimeter = [];
    for (let i = 0; i < divisions; i++) perimeter.push(i);
    for (let i = 0; i < divisions; i++) perimeter.push(i * stride + divisions);
    for (let i = divisions; i > 0; i--) perimeter.push(divisions * stride + i);
    for (let i = divisions; i > 0; i--) perimeter.push(i * stride);

    function makeIndices() {
        const result = [];
        for (let z = 0; z < divisions; z++) for (let x = 0; x < divisions; x++) {
            const a = z * stride + x;
            result.push(a, a + stride, a + 1, a + 1, a + stride, a + stride + 1);
        }
        for (let i = 0; i < perimeter.length; i++) {
            const next = (i + 1) % perimeter.length;
            const lower = stride * stride;
            result.push(perimeter[i], lower + i, perimeter[next], perimeter[next], lower + i, lower + next);
        }
        return new Uint16Array(result);
    }

    let program;
    try { program = makeProgram(); }
    catch (error) {
        element("error").textContent = `Could not start the renderer. ${error.message}`;
        return;
    }
    const projectionNames = ["focus", "right", "up", "outward", "extent", "depthRange",
        "perspectiveScale", "eyeDistance", "nearPlane", "farPlane", "reflectionPass", "reflectionHeight"];
    const uniforms = Object.fromEntries([...projectionNames, ...worldSunUniforms,
        "mapOrigin", "mapSize", "showRoads", "showTiles", "tileOrigin", "tileSize", "roadMesh", "roadFocus",
        "roadMeshRadius", "pathProjectionExtent", "footprintColour", "groundLayers", "groundRegions", "materialBlend", "hasGroundMaterials",
        "pathFootprints", "pathColour", "showPaths", "hasPathFootprints", "terrainMask", "hasTerrainMask", "holeTileCount", "holeTiles",
        "holeMasks", "terrainMayHaveHoles", "portalCount", "portalRows[0]", "hasSnowCover", "fieldMask", "fieldBounds",
        "hasFieldMask", "grassCover", "hasGrassCover", "grassLayer"].map((name) =>
        [name, gl.getUniformLocation(program, name)]));
    const indices = makeIndices();
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.enable(gl.DEPTH_TEST);
    gl.enableVertexAttribArray(0);
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "roads"), 0);
    gl.uniform1i(uniforms.groundLayers, 1);
    gl.uniform1i(uniforms.groundRegions, 2);
    gl.uniform1i(uniforms.pathFootprints, 3);
    gl.uniform1i(uniforms.terrainMask, 4);
    gl.uniform1i(uniforms.fieldMask, 5);
    gl.uniform1i(uniforms.pathColour, 8);
    gl.uniform1i(uniforms.grassCover, 9);
    gl.uniform1i(uniforms.holeMasks, 12);
    const emptyGround = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, emptyGround);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.activeTexture(gl.TEXTURE0);
    gl.clearColor(0.075, 0.11, 0.13, 1);

    const tileKey = (x, z, size) => `${x}/${z}/${size}`;

    function bufferCache() {
        const rows = new Map();
        let bytes = 0;
        let limit = 0;
        function trim(to) {
            while (bytes > to) {
                const [first, row] = rows.entries().next().value;
                gl.deleteBuffer(row.buffer);
                rows.delete(first);
                bytes -= row.bytes;
            }
        }
        return {
            get bytes() { return bytes; },
            setLimit(next) {
                limit = next;
                trim(limit);
            },
            get(key, makeData) {
                const previous = rows.get(key);
                if (previous) {
                    rows.delete(key);
                    rows.set(key, previous);
                    return previous.buffer;
                }
                const data = makeData();
                if (data.byteLength > limit) throw new Error("A geometry tile exceeds the cache limit.");
                trim(limit - data.byteLength);
                const buffer = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
                gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
                rows.set(key, { buffer, bytes: data.byteLength });
                bytes += data.byteLength;
                return buffer;
            },
            clear() {
                for (const row of rows.values()) gl.deleteBuffer(row.buffer);
                rows.clear();
                bytes = 0;
            },
            removeWhere(test) {
                for (const [key, row] of rows) if (test(key)) {
                    gl.deleteBuffer(row.buffer);
                    rows.delete(key);
                    bytes -= row.bytes;
                }
            }
        };
    }

    function decode(encoded, expected) {
        if (typeof encoded !== "string" || encoded.length !== 4 * Math.ceil(expected / 3)) {
            throw new Error("A map data block has the wrong size.");
        }
        const bytes = new Uint8Array(expected);
        const blockSize = 64 * 1024; // A multiple of four keeps base64 groups intact.
        let offset = 0;
        for (let at = 0; at < encoded.length; at += blockSize) {
            const block = atob(encoded.slice(at, at + blockSize));
            if (offset + block.length > expected) throw new Error("A map data block has the wrong size.");
            for (let i = 0; i < block.length; i++) bytes[offset++] = block.charCodeAt(i);
        }
        if (offset !== expected) throw new Error("A map data block has the wrong size.");
        return bytes;
    }

    function readMap(data, heightBytes, assets) {
        if (data.format !== "redview-world-1") throw new Error("This file is not a Redview world terrain export.");
        const [minX, minZ, maxX, maxZ] = data.bounds;
        const size = maxX - minX;
        if (![minX, minZ, maxX, maxZ].every(Number.isSafeInteger) ||
            size !== maxZ - minZ || size < 256 || size > 65536 || (size & (size - 1)) ||
            !Number.isFinite(data.unitMetres) || data.unitMetres <= 0 || data.unitMetres > 1 ||
            !Array.isArray(data.tiles) || !data.tiles.length || data.tiles.length > 2400) {
            throw new Error("The map has invalid terrain bounds, scale or tile count.");
        }
        const tiles = new Map();
        const sizes = new Set();
        const ancestors = new Set();
        for (const [i, tile] of data.tiles.entries()) {
            const [x, z, length] = tile;
            if (![x, z, length].every(Number.isSafeInteger) || length < 64 || length > size ||
                (length & (length - 1)) || x < minX || z < minZ || x + length > maxX || z + length > maxZ ||
                (x - minX) % length || (z - minZ) % length || tiles.has(tileKey(x, z, length))) {
                throw new Error("The map contains an invalid or duplicate tile.");
            }
            tiles.set(tileKey(x, z, length), i * samples ** 2 * 2);
            sizes.add(length);
            for (let parent = length * 2; parent <= size; parent *= 2) {
                const parentX = minX + Math.floor((x - minX) / parent) * parent;
                const parentZ = minZ + Math.floor((z - minZ) / parent) * parent;
                ancestors.add(tileKey(parentX, parentZ, parent));
            }
        }
        const heightLength = data.tiles.length * samples ** 2 * 2;
        let heightStream;
        let bytes;
        if (heightBytes) {
            bytes = new Uint8Array(heightLength);
            heightStream = createHeightStream(data, bytes, heightBytes, assets, tiles);
        } else bytes = decode(data.heights, heightLength);
        if (bytes.byteLength !== heightLength) throw new Error("The map has incomplete terrain heights.");
        const mask = readFootprint(data.roads);
        const landmark = (point) => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) &&
            point[0] >= minX && point[0] <= maxX && point[1] >= minZ && point[1] <= maxZ ? point : null;
        const roadMeshes = data.roadMeshes ? readRoadMeshes(data.roadMeshes, [minX, minZ, maxX, maxZ]) : null;
        const heights = new DataView(bytes.buffer);
        const holes = data.zeroHeightHoles === true ? extractTerrainHoles(data.tiles, heights, heightStream?.baseTiles) : [];
        const portals = data.portals ?? [];
        if (!Array.isArray(portals) || portals.length > maxWorldPortals || portals.some(row =>
            !Array.isArray(row) || row.length !== 16 || !row.every(Number.isFinite) ||
            row[12] <= 0 || row[13] <= row[15] || row[14] < row[13])) {
            throw new Error("The map has invalid tunnel openings.");
        }
        const zones = data.zones && readZones(data.zones);
        const colourGrade = readWorldColourGrade(data.colourGrade, zones, data.scenery?.ground?.biomes, decode);
        return { minX, minZ, maxX, maxZ, size, tiles, ancestors, sizes: [...sizes].sort((a, b) => a - b),
            heights, unit: data.unitMetres, mask, paths: readFootprint(data.paths),
            roadCoverage: mask && indexRoadCoverage(mask, minX, minZ, size),
            cloverleaf: landmark(data.cloverleaf), gullwing: landmark(data.gullwing), grandPeak: landmark(data.grandPeak),
            lastStallion: landmark(data.lastStallion),
            holes, portals: new Float32Array(portals.flat()), roadMeshes, heightStream, zones, colourGrade, tileCount: data.tiles.length };
    }

    function readZones({ names, grid }) {
        if (!Array.isArray(names) || !names.length || names.length > 255 ||
            names.some(name => typeof name !== "string" || !name.trim() || name.length > 80)) {
            throw new Error("The map has invalid area names.");
        }
        const cells = decode(grid, 128 ** 2);
        if (cells.some(cell => cell >= names.length)) throw new Error("The map has an unknown area index.");
        return { names, cells };
    }

    function updateArea() {
        const heading = element("map-area");
        let name = "World map";
        if (map.zones) {
            const u = Math.max(0, Math.min(127, Math.floor((camera.x - map.minX) * 128 / map.size)));
            const v = Math.max(0, Math.min(127, Math.floor((camera.z - map.minZ) * 128 / map.size)));
            const area = camera.extent > 2400 ? 0 : map.zones.cells[v * 128 + u];
            name = map.zones.names[area];
        }
        if (heading.textContent !== name) heading.textContent = name;
    }

    function createHeightStream(data, destination, initial, assets, ready) {
        const stride = samples ** 2 * 2;
        const { baseTiles, sectorFiles } = data.heightIndex ?? {};
        if (!Array.isArray(baseTiles) || !baseTiles.length || !Array.isArray(sectorFiles) ||
            sectorFiles.length > data.tiles.length || initial.byteLength !== baseTiles.length * stride) {
            throw new Error("The map has an incomplete terrain index.");
        }
        const indices = new Set();
        function claim(list) {
            for (const index of list) {
                if (!Number.isSafeInteger(index) || index < 0 || index >= data.tiles.length || indices.has(index)) {
                    throw new Error("The map has a repeated or invalid height tile.");
                }
                indices.add(index);
            }
        }
        claim(baseTiles);
        for (const sector of sectorFiles) {
            if (!sector || !Array.isArray(sector.tiles) || !sector.tiles.length ||
                !Number.isSafeInteger(sector.x) || !Number.isSafeInteger(sector.z) || sector.x % 1024 || sector.z % 1024 ||
                !/^height\/[a-f0-9]{32}\.gz$/.test(sector.file)) throw new Error("The map has an invalid terrain sector.");
            claim(sector.tiles);
        }
        if (indices.size !== data.tiles.length) throw new Error("The map does not index every terrain tile.");
        ready.clear();
        function place(indices, payload) {
            for (const [i, index] of indices.entries()) {
                const offset = index * stride;
                destination.set(payload.subarray(i * stride, (i + 1) * stride), offset);
                ready.set(tileKey(...data.tiles[index]), offset);
            }
        }
        place(baseTiles, initial);
        const transport = new AbortController();
        const attempted = new Set();
        let running = 0, missing = 0;
        return {
            baseTiles,
            get missing() { return missing; },
            abort() { transport.abort(); },
            requestNear(x, z, extent, roadRadius) {
                if (extent > 1800 || running >= 4) return;
                const radius = Math.max(640, extent * 2, roadRadius);
                const pending = sectorFiles.filter(sector => !attempted.has(sector)).map(sector => ({ sector,
                    distance: Math.hypot(Math.max(sector.x - x, x - sector.x - 1024, 0), Math.max(sector.z - z, z - sector.z - 1024, 0)) }))
                    .filter(row => row.distance <= radius).sort((a, b) => a.distance - b.distance);
                for (const { sector } of pending.slice(0, 4 - running)) {
                    attempted.add(sector);
                    running++;
                    readGzip(assets, sector.file, { signal: transport.signal })
                        .then(response => response.arrayBuffer())
                        .then(buffer => {
                            if (buffer.byteLength !== sector.tiles.length * stride) throw new Error("Incomplete terrain sector.");
                            if (transport.signal.aborted) return;
                            place(sector.tiles, new Uint8Array(buffer));
                            terrainCache.removeWhere(key => {
                                const [tx, tz, size] = key.split("/").map(Number);
                                const margin = Math.max(2, size / divisions / 2);
                                return tx - margin <= sector.x + 1024 && tx + size + margin >= sector.x &&
                                    tz - margin <= sector.z + 1024 && tz + size + margin >= sector.z;
                            });
                        })
                        .catch(() => { if (!transport.signal.aborted) missing++; })
                        .finally(() => {
                            running--;
                            if (!transport.signal.aborted) scheduleDraw();
                        });
                }
            }
        };
    }

    function extractTerrainHoles(tiles, heights, ready = tiles.keys()) {
        const holes = [];
        for (const i of ready) {
            const start = i * samples ** 2 * 2;
            const missing = [];
            for (let cell = 0; cell < samples ** 2; cell++)
                if (heights.getUint16(start + cell * 2, true) === 0) missing.push(cell);
            if (!missing.length) continue;
            if (holes.length === maxHoleTiles || missing.length === samples ** 2)
                throw new Error("The map has too many terrain openings or a tile with no height samples.");
            const mask = new Uint8Array(samples ** 2);
            for (const cell of missing) mask[cell] = 255;
            holes.push({ tile: tiles[i], mask });

            // Keep the geometry near the rim at the local elevation. The mask
            // removes the opening from both the visible pass and its shadows.
            let rim = missing;
            while (rim.length) {
                const inner = [];
                for (const cell of rim) {
                    const col = cell % samples, row = Math.floor(cell / samples);
                    const neighbours = [];
                    if (col > 0) neighbours.push(cell - 1);
                    if (col + 1 < samples) neighbours.push(cell + 1);
                    if (row > 0) neighbours.push(cell - samples);
                    if (row + 1 < samples) neighbours.push(cell + samples);
                    const nearby = neighbours.map(n => heights.getUint16(start + 2 * n, true)).filter(Boolean);
                    if (!nearby.length) inner.push(cell);
                    else heights.setUint16(start + 2 * cell, Math.round(nearby.reduce((sum, h) => sum + h, 0) / nearby.length), true);
                }
                rim = inner;
            }
        }
        return holes;
    }

    function loadHoleTexture(holes) {
        if (!holes.length) return null;
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, samples, samples, holes.length);
        const alignment = gl.getParameter(gl.UNPACK_ALIGNMENT);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        for (const [i, hole] of holes.entries())
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, samples, samples, 1, gl.RED, gl.UNSIGNED_BYTE, hole.mask);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, alignment);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return { texture, bytes: holes.length * samples ** 2, bounds: new Float32Array(holes.flatMap(hole => hole.tile)) };
    }

    function readFootprint(data) {
        if (!data) return null;
        const width = data.width;
        if (!Number.isSafeInteger(width) || width < 8 || width > 4096 || (width & (width - 1))
            || width > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error("A surface footprint has an unsupported size.");
        return { width, bits: decode(data.bits, width ** 2 / 8) };
    }

    function indexRoadCoverage({ width, bits }, minX, minZ, size) {
        const leaf = 128;
        const columns = size / leaf;
        const covered = new Uint8Array(columns ** 2);
        const scale = columns / width;
        if (scale > 1) {
            for (let z = 0; z < columns; z++) for (let x = 0; x < columns; x++) {
                const i = Math.floor(z / scale) * width + Math.floor(x / scale);
                covered[z * columns + x] = (bits[i >> 3] >> (i & 7)) & 1;
            }
        } else {
            for (let byte = 0; byte < bits.length; byte++) {
                const value = bits[byte];
                if (!value) continue;
                const row = Math.floor(byte * 8 / width), column = byte * 8 % width;
                const start = Math.floor(row * scale) * columns;
                for (let bit = 0; bit < 8; bit++) {
                    if (value & (1 << bit)) covered[start + Math.floor((column + bit) * scale)] = 1;
                }
            }
        }
        const nodes = new Set();
        for (let z = 0; z < columns; z++) for (let x = 0; x < columns; x++) {
            if (!covered[z * columns + x]) continue;
            for (let cells = 1; cells <= columns; cells *= 2) {
                const key = tileKey(minX + Math.floor(x / cells) * cells * leaf,
                    minZ + Math.floor(z / cells) * cells * leaf, cells * leaf);
                if (nodes.has(key)) break;
                nodes.add(key);
            }
        }
        return nodes;
    }

    function readRoadMeshes(data, [minX, minZ, maxX, maxZ]) {
        if (!Array.isArray(data.tiles) || data.tiles.length > 20000) throw new Error("Invalid road mesh tile list.");
        let cursor = 0;
        const tiles = data.tiles.map(([x, z, count]) => {
            if (![x, z, count].every(Number.isSafeInteger) || x < minX || x >= maxX || z < minZ || z >= maxZ ||
                count <= 0 || count > 150000 || count % 3 || (x - minX) % 512 || (z - minZ) % 512) {
                throw new Error("Invalid road mesh tile.");
            }
            const offset = cursor;
            cursor += count * 12;
            if (cursor > 24 * bytesPerMiB) throw new Error("The road mesh data exceeds the size limit.");
            return { x, z, count, offset };
        });
        return { tiles, bytes: decode(data.xyz, cursor) };
    }

    function readHeight(x, z) {
        for (const size of map.sizes) {
            let tileX = Math.min(map.maxX - size, map.minX + Math.floor((x - map.minX) / size) * size);
            let tileZ = Math.min(map.maxZ - size, map.minZ + Math.floor((z - map.minZ) / size) * size);
            let offset = map.tiles.get(tileKey(tileX, tileZ, size));
            if (offset === undefined) {
                // A shared boundary can be the last edge of the adjacent recorded tile.
                const west = x === tileX && tileX > map.minX;
                const south = z === tileZ && tileZ > map.minZ;
                if (west) offset = map.tiles.get(tileKey(tileX - size, tileZ, size));
                if (offset !== undefined) tileX -= size;
                else if (south) {
                    tileZ -= size;
                    offset = map.tiles.get(tileKey(tileX, tileZ, size));
                    if (offset === undefined && west) {
                        tileX -= size;
                        offset = map.tiles.get(tileKey(tileX, tileZ, size));
                    }
                }
            }
            if (offset === undefined) continue;
            const gx = (x - tileX) * (samples - 1) / size;
            const gz = (z - tileZ) * (samples - 1) / size;
            const ix = Math.min(samples - 2, Math.floor(gx));
            const iz = Math.min(samples - 2, Math.floor(gz));
            const at = offset + (iz * samples + ix) * 2;
            const a = map.heights.getUint16(at, true);
            const b = map.heights.getUint16(at + 2, true);
            const c = map.heights.getUint16(at + samples * 2, true);
            const d = map.heights.getUint16(at + samples * 2 + 2, true);
            const top = a + (b - a) * (gx - ix);
            const bottom = c + (d - c) * (gx - ix);
            return (top + (bottom - top) * (gz - iz)) * map.unit;
        }
        return 0;
    }

    function loadRoadTexture(mask) {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        const width = mask?.width ?? 1;
        const pixels = new Uint8Array(width * width);
        if (mask) {
            for (let i = 0; i < pixels.length; i++) pixels[i] = ((mask.bits[i >> 3] >> (i & 7)) & 1) * 255;
        }
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        const levels = Math.log2(width) + 1;
        gl.texStorage2D(gl.TEXTURE_2D, levels, gl.R8, width, width);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, width, gl.RED, gl.UNSIGNED_BYTE, pixels);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.generateMipmap(gl.TEXTURE_2D);
        const error = gl.getError();
        if (error !== gl.NO_ERROR) {
            gl.deleteTexture(texture);
            throw new Error(`Could not allocate the road texture (WebGL error ${error}).`);
        }
        return { texture, bytes: (4 * width ** 2 - 1) / 3 };
    }

    function openMap(data, { heightBytes, assets } = {}) {
        const next = readMap(data, heightBytes, assets);
        const groundSource = data.scenery?.ground;
        const biomePixels = groundSource && decode(groundSource.biomes, 128 ** 2 * 3);
        const surfacePixels = groundSource?.worldMask && decode(groundSource.worldMask, 256 ** 2 * 3);
        const snowPixels = groundSource?.snowCover && decode(groundSource.snowCover, 256 ** 2);
        const grassPixels = groundSource?.grassCover && decode(groundSource.grassCover, 512 ** 2);
        const field = groundSource?.fields && readFieldCover(groundSource.fields, data.scenery.models.length);
        const roads = loadRoadTexture(next.mask);
        const paths = next.paths ? loadRoadTexture(next.paths) : null;
        const newLighting = createWorldDaylight(gl, data.sky, makeProgram, scheduleDraw, assets, data.lights);
        let nextScenery, nextEffects, nextSpray;
        try {
            if (data.scenery) nextScenery = createWorldScenery(gl, data.scenery, makeProgram, mapProjection, projectionNames, scheduleDraw, next.portals, assets);
            if (next.colourGrade || data.sky) nextEffects = createWorldPostEffects(gl, next.colourGrade, makeProgram, scheduleDraw);
            if (data.scenery?.spray?.length) nextSpray = createWorldSpray(gl, data.scenery.spray, makeProgram, mapProjection, projectionNames);
        } catch (error) {
            gl.deleteTexture(roads.texture);
            if (paths) gl.deleteTexture(paths.texture);
            nextScenery?.destroy();
            nextEffects?.destroy();
            newLighting.destroy();
            throw error;
        }
        scenery?.destroy();
        lighting?.destroy();
        postEffects?.destroy();
        spray?.destroy();
        map?.heightStream?.abort();
        map?.assets?.close?.();
        next.assets = assets;
        next.openedAt = performance.now();
        freeReflection();
        lighting = newLighting;
        postEffects = nextEffects;
        spray = nextSpray;
        scenery = nextScenery;
        if (ground) {
            if (ground.texture) gl.deleteTexture(ground.texture);
            gl.deleteTexture(ground.regions);
            if (ground.maskTexture) gl.deleteTexture(ground.maskTexture);
            if (ground.fieldTexture) gl.deleteTexture(ground.fieldTexture);
            if (ground.grassTexture) gl.deleteTexture(ground.grassTexture);
        }
        ground = groundSource ? { source: groundSource, textures: data.scenery.textures, biomePixels, mask: surfacePixels, assets, field } : undefined;
        if (ground) {
            ground.regions = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, ground.regions);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 128, 128, 0, gl.RGB, gl.UNSIGNED_BYTE, biomePixels);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            if (grassPixels) {
                ground.grassTexture = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, ground.grassTexture);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 512, 512, 0, gl.RED, gl.UNSIGNED_BYTE, grassPixels);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            }
            ground.baseBytes = biomePixels.length + (grassPixels?.length ?? 0);
            if (surfacePixels || snowPixels) {
                const pixels = new Uint8Array(256 ** 2 * 4);
                for (let i = 0; i < 256 ** 2; i++) {
                    if (surfacePixels) pixels.set(surfacePixels.subarray(i * 3, i * 3 + 3), i * 4);
                    pixels[i * 4 + 3] = snowPixels?.[i] ?? 0;
                }
                ground.maskTexture = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, ground.maskTexture);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                ground.baseBytes += pixels.byteLength;
            }
            ground.hasSurfaceMask = !!surfacePixels;
            ground.hasSnow = !!snowPixels;
            ground.bytes = ground.baseBytes;
        }
        next.scatter = data.scenery?.scatter;
        next.hasDaylight = !!data.sky;
        next.detailedRoads = data.scenery?.models.some(model => model.group === "Roads");
        next.detailedPaths = data.scenery?.models.some(model => model.group === "Paths");
        terrainCache.clear();
        roadCache.clear();
        if (roadTexture) gl.deleteTexture(roadTexture);
        roadTexture = roads.texture;
        roadTextureBytes = roads.bytes;
        if (pathTexture) gl.deleteTexture(pathTexture);
        if (holeTexture) gl.deleteTexture(holeTexture.texture);
        holeTexture = loadHoleTexture(next.holes);
        if (pathProjection) {
            gl.deleteFramebuffer(pathProjection.framebuffer);
            gl.deleteTexture(pathProjection.colour);
            pathProjection = undefined;
        }
        pathTexture = paths?.texture;
        pathBytes = paths?.bytes ?? 0;
        element("roads-control").hidden = !next.mask && !next.roadMeshes;
        element("detail-control").hidden = false;
        element("scenery-controls").hidden = !scenery;
        element("ground-control").hidden = !ground;
        element("water-control").hidden = !data.scenery?.models.some(model => model.group === "Water");
        element("motion-control").hidden = !(scenery?.hasMotion || scenery?.hasWater || spray);
        element("paths-control").hidden = !next.paths && !next.detailedPaths;
        element("scatter-control").hidden = !next.scatter;
        element("daylight-control").hidden = !data.sky;
        element("clock-control").hidden = !data.sky;
        if (!data.sky) pauseTime();
        element("shadow-control").hidden = !data.sky;
        element("effects-control").hidden = !nextEffects;
        element("cloverleaf").hidden = !next.cloverleaf;
        element("gullwing").hidden = !next.gullwing;
        element("grandPeak").hidden = !next.grandPeak;
        element("lastStallion").hidden = !next.lastStallion;
        for (const [id, fallback] of Object.entries(landmarkLabels)) {
            const label = data.landmarkLabels?.[id];
            element(id).textContent = typeof label === "string" && label.trim() && label.length <= 48 ? label : fallback;
        }
        map = next;
        element("coverage").textContent = `${(map.size / 1000).toFixed(3)} km square · ${map.tileCount} source height tiles`;
        element("error").textContent = "";
        applyBudget();
        fit();
        if (!applyViewLink() && Array.isArray(data.startView)) applyView(data.startView);
        if (editorPreview) updateEditorPreview(true);
    }

    function focusPreview(position) {
        if (!map || !Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) return;
        const [x, y, z] = position;
        applyView([x, z, 145, camera.yaw, 0.72, y]);
    }

    function updateEditorPreview(focus) {
        if (!map) return;
        const matched = scenery?.namedPlacements(previewObjects) ?? [];
        previewMatched = matched;
        previewInstances = matched.filter(Boolean);
        previewHighlight = new Set(previewSelected.map(index => matched[index]).filter(Boolean));
        window.parent.postMessage({
            type: "mapsim-count", matched: previewInstances.length, total: previewObjects.filter(Boolean).length
        }, location.origin);
        if (focus && previewInstances.length) focusPreview(previewInstances[0].slice(10));
        scheduleDraw();
    }

    async function loadGroundTextures(entry) {
        entry.loading = true;
        const layers = ["sand", "desertRock", "forest", "forestRock", "rural", "mountain", "snow"];
        if (entry.field) layers.push("fieldSoil", "fieldGrass");
        let texture, fieldTexture;
        try {
            const images = await Promise.all(layers.map((layer) => new Promise((resolve, reject) => {
                const image = new Image();
                image.onload = () => resolve(image);
                image.onerror = () => reject(new Error(`Could not load terrain texture ${layer}.`));
                const source = worldTextureUrl(entry.textures[entry.source.layers[layer]], entry.assets);
                if (!source) {
                    reject(new Error(`Missing terrain texture ${layer}.`));
                } else image.src = source;
            })));
            if (ground !== entry) return;
            // Image decoding yielded to the render loop. Attribute any error
            // from that earlier frame separately from the uploads below.
            const renderError = gl.getError();
            if (renderError !== gl.NO_ERROR) console.warn(`WebGL error before ground upload: ${renderError}.`);
            const size = budget < 128 ? 256 : 512;
            const bitmap = new OffscreenCanvas(size, size);
            const context = bitmap.getContext("2d", { willReadFrequently: true });
            texture = gl.createTexture();
            gl.activeTexture(gl.TEXTURE1);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(size) + 1, gl.RGBA8, size, size, layers.length);
            for (let i = 0; i < layers.length; i++) {
                context.clearRect(0, 0, size, size);
                context.drawImage(images[i], 0, 0, size, size);
                const pixels = context.getImageData(0, 0, size, size).data;
                gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            }
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
            if (entry.field) {
                const { width, height, pixels } = entry.field;
                gl.activeTexture(gl.TEXTURE5);
                fieldTexture = gl.createTexture();
                gl.bindTexture(gl.TEXTURE_2D, fieldTexture);
                gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0, gl.RED, gl.UNSIGNED_BYTE, pixels);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            }
            const error = gl.getError();
            if (error !== gl.NO_ERROR) throw new Error(`Ground textures could not load (WebGL ${error}).`);
            Object.assign(entry, { texture, fieldTexture, size,
                bytes: layers.length * (4 * size ** 2 - 1) / 3 * 4 + entry.baseBytes + (entry.field?.pixels.length ?? 0) });
        } catch (error) {
            if (texture) gl.deleteTexture(texture);
            if (fieldTexture) gl.deleteTexture(fieldTexture);
            if (ground === entry) element("error").textContent = error.message;
        } finally {
            gl.activeTexture(gl.TEXTURE0);
            scheduleDraw();
        }
    }

    function readFieldCover(data, modelCount) {
        const { width, height, bounds, crop, pixels, scale = [1, 1, 1] } = data;
        if (![width, height].every(n => Number.isSafeInteger(n) && n >= 2 && n <= 1024) ||
            !Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[2] <= 0 || bounds[3] <= 0 ||
            !Array.isArray(scale) || scale.length !== 3 || !scale.every(n => Number.isFinite(n) && n > 0 && n <= 20) || scale[1] > scale[2] ||
            !Number.isSafeInteger(crop) || crop < 0 || crop >= modelCount) throw new Error("The map has invalid field cover.");
        return { width, height, bounds, crop, scale, pixels: decode(pixels, width * height) };
    }

    function fieldCoverage(x, z) {
        const field = ground?.field;
        if (!field) return 0;
        const [left, bottom, spanX, spanZ] = field.bounds;
        const u = Math.floor((x - left) * field.width / spanX);
        const v = Math.floor((z - bottom) * field.height / spanZ);
        return u >= 0 && v >= 0 && u < field.width && v < field.height ? field.pixels[v * field.width + u] / 255 : 0;
    }

    function footprintAt(mask, x, z) {
        if (!mask) return false;
        const px = Math.floor((x - map.minX) / map.size * mask.width);
        const pz = Math.floor((z - map.minZ) / map.size * mask.width);
        const i = pz * mask.width + px;
        return px >= 0 && pz >= 0 && px < mask.width && pz < mask.width && !!(mask.bits[i >> 3] & (1 << (i & 7)));
    }

    function coverInstances(quality) {
        if (!map.scatter || !ground?.biomePixels || !element("scatter").checked || !element("foliage").checked ||
            camera.top || camera.extent > 520 * quality) return [];
        const distance = 140 * quality;
        const spacing = 3.25;
        const rows = [];
        const hash = (x,z,salt) => {
            const n = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(salt, 1442695041);
            return (((Math.imul(n ^ (n >>> 13), 1274126177)) >>> 0) / 4294967296);
        };
        for (let gz = Math.floor((camera.z - distance) / spacing); gz <= (camera.z + distance) / spacing; gz++) {
            for (let gx = Math.floor((camera.x - distance) / spacing); gx <= (camera.x + distance) / spacing; gx++) {
                const x = (gx + hash(gx, gz, 1)) * spacing;
                const z = (gz + hash(gx, gz, 2)) * spacing;
                const field = fieldCoverage(x, z);
                if (hash(gx, gz, 0) > (field > 0.43 ? 0.79 * field : 0.31)) continue;
                if (x <= map.minX + 1 || x >= map.maxX - 1 || z <= map.minZ + 1 || z >= map.maxZ - 1 ||
                    Math.hypot(x - camera.x, z - camera.z) > distance || footprintAt(map.mask, x, z) || footprintAt(map.paths, x, z)) continue;
                const y = readHeight(x, z);
                if (y < 68 || scenery?.coversGround(x, y, z) ||
                    Math.abs(readHeight(x + 1, z) - y) > 1.3 || Math.abs(readHeight(x, z + 1) - y) > 1.3) continue;
                const u = (x - map.minX) / map.size, v = (z - map.minZ) / map.size;
                const b = (Math.floor(v * 128) * 128 + Math.floor(u * 128)) * 3;
                const m = (Math.floor(v * 256) * 256 + Math.floor(u * 256)) * 3;
                if (field < 0.43 && ground.mask && Math.min(...ground.mask.subarray(m, m + 3)) > 196 && hash(gx, gz, 4) > 0.48) continue;
                const region = Array.from(ground.biomePixels.subarray(b, b + 3));
                region.push(255 - region.reduce((a, c) => a + c, 0));
                const templates = field > 0.43 ? [ground.field.crop] : map.scatter[region.indexOf(Math.max(...region))];
                if (!templates?.length) continue;
                const model = templates[Math.floor(hash(gx, gz, 5) * templates.length)];
                const angle = hash(gx, gz, 6) * 2 * Math.PI;
                const variance = hash(gx, gz, 7);
                const scale = 0.42 + variance * 0.62;
                const [horizontal, short, tall] = field > 0.43 ? ground.field.scale : [scale, scale, scale];
                const vertical = short + variance * (tall - short);
                const cos = Math.cos(angle) * horizontal, sin = Math.sin(angle) * horizontal;
                rows.push([model, cos, 0, sin, 0, vertical, 0, -sin, 0, cos, x, y, z]);
            }
        }
        return rows;
    }

    function terrainVertices(x, z, size) {
        const fields = 5;
        const vertices = new Float32Array((stride ** 2 + perimeter.length) * fields);
        const step = size / divisions;
        const gradientStep = Math.max(2, step / 2);
        for (let row = 0; row <= divisions; row++) for (let col = 0; col <= divisions; col++) {
            const at = (row * stride + col) * fields;
            const worldX = x + col * step, worldZ = z + row * step;
            const west = Math.max(map.minX, worldX - gradientStep);
            const east = Math.min(map.maxX, worldX + gradientStep);
            const south = Math.max(map.minZ, worldZ - gradientStep);
            const north = Math.min(map.maxZ, worldZ + gradientStep);
            vertices[at] = worldX;
            vertices[at + 1] = readHeight(worldX, worldZ);
            vertices[at + 2] = worldZ;
            vertices[at + 3] = (readHeight(east, worldZ) - readHeight(west, worldZ)) / (east - west);
            vertices[at + 4] = (readHeight(worldX, north) - readHeight(worldX, south)) / (north - south);
        }
        for (const [i, upper] of perimeter.entries()) {
            const at = (stride ** 2 + i) * fields;
            vertices.copyWithin(at, upper * fields, (upper + 1) * fields);
            vertices[at + 1] -= Math.max(4, size / 16);
        }
        return vertices;
    }

    function cameraAxes() {
        if (camera.top) return { right: [1, 0, 0], up: [0, 0, -1], outward: [0, 1, 0] };
        const sy = Math.sin(camera.yaw), cy = Math.cos(camera.yaw);
        const sp = Math.sin(camera.pitch), cp = Math.cos(camera.pitch);
        return { right: [cy, 0, -sy], up: [-sy * sp, cp, -cy * sp], outward: [sy * cp, sp, cy * cp] };
    }

    function extents(width, height) {
        const aspect = width / Math.max(1, height);
        return [camera.extent * Math.max(1, aspect), camera.extent * Math.max(1, 1 / aspect)];
    }

    function selectTiles(view, pixelSize, roadRadius) {
        const selected = [];
        const { halfWidth, halfHeight, right, up, outward, focusHeight, eyeDistance, near, aspect } = view;
        const roadTileSize = budget < 128 ? 256 : 128;
        const scale = Math.max(0.7, Math.sqrt(256 / budget));
        // Project a conservative terrain box into the current view.
        function visit(x, z, size, covered) {
            const half = size / 2;
            const relX = x + half - camera.x, relZ = z + half - camera.z;
            const low = -Math.max(4, size / 16), high = 65535 * map.unit;
            const relY = (low + high) / 2 - focusHeight, halfY = (high - low) / 2;
            const center = ([x, y, z]) => relX * x + relY * y + relZ * z;
            const radius = ([x, y, z]) => (Math.abs(x) + Math.abs(z)) * half + Math.abs(y) * halfY;
            const maxDepth = eyeDistance - center(outward) + radius(outward);
            if (eyeDistance && maxDepth <= near) return;
            const frustumX = eyeDistance ? maxDepth * halfFov * aspect : halfWidth;
            const frustumY = eyeDistance ? maxDepth * halfFov : halfHeight;
            if (Math.abs(center(right)) > frustumX + radius(right) ||
                Math.abs(center(up)) > frustumY + radius(up)) return;
            const dx = Math.max(x - camera.x, camera.x - x - size, 0);
            const dz = Math.max(z - camera.z, camera.z - z - size, 0);
            const distance = Math.hypot(dx, dz);
            let target = Math.max(budget < 128 ? 128 : 64, pixelSize * 180 * scale, distance * 0.56 * scale);
            const key = tileKey(x, z, size);
            const hasTerrain = covered || map.tiles.has(key);
            if (!hasTerrain && !map.ancestors.has(key)) return;
            // Keep the terrain grade under nearby pavement at a finer spacing.
            // This resamples available heights without moving either surface.
            if (roadRadius && distance < roadRadius && map.roadCoverage?.has(key)) target = Math.min(target, roadTileSize);
            if (hasTerrain && size <= target) {
                selected.push([x, z, size]);
                return;
            }
            visit(x, z, half, hasTerrain);
            visit(x + half, z, half, hasTerrain);
            visit(x, z + half, half, hasTerrain);
            visit(x + half, z + half, half, hasTerrain);
        }
        visit(map.minX, map.minZ, map.size, false);
        return selected;
    }

    function project(uniforms, view, casting = false) {
        const { halfWidth, halfHeight, right, up, outward, focusHeight, eyeDistance, near, aspect } = view;
        gl.uniform3f(uniforms.focus, camera.x, focusHeight, camera.z);
        gl.uniform3fv(uniforms.right, right);
        gl.uniform3fv(uniforms.up, up);
        gl.uniform3fv(uniforms.outward, outward);
        gl.uniform2f(uniforms.extent, halfWidth, halfHeight);
        gl.uniform1f(uniforms.depthRange, 2 * map.size + 65536 * map.unit);
        gl.uniform2f(uniforms.perspectiveScale, halfFov * aspect, halfFov);
        gl.uniform1f(uniforms.eyeDistance, eyeDistance);
        gl.uniform1f(uniforms.nearPlane, near);
        gl.uniform1f(uniforms.farPlane, eyeDistance + map.size * 3);
        gl.uniform1i(uniforms.reflectionPass, view.mirrored === true);
        gl.uniform1f(uniforms.reflectionHeight, view.waterHeight ?? 0);
        if (map.portals.length) gl.uniform4fv(uniforms["portalRows[0]"], map.portals);
        lighting.bind(uniforms, casting, view, [camera.x, focusHeight, camera.z], map, ground?.regions,
            map.hasDaylight && element("daylight").checked);
    }

    function projectPaths(view, extent, quality) {
        if (!pathProjection) {
            const colour = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, colour);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, pathResolution, pathResolution);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            const framebuffer = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colour, 0);
            gl.bindTexture(gl.TEXTURE_2D, null);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.deleteFramebuffer(framebuffer);
                gl.deleteTexture(colour);
                return 0;
            }
            pathProjection = { framebuffer, colour };
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, pathProjection.framebuffer);
        gl.viewport(0, 0, pathResolution, pathResolution);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
        gl.disable(gl.DEPTH_TEST);
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        const overhead = { ...view, halfWidth: extent, halfHeight: extent, eyeDistance: 0,
            right: [1, 0, 0], up: [0, 0, 1], outward: [0, 1, 0] };
        const draw = scenery.draw(overhead, camera, 2 * extent / pathResolution, quality,
            new Set(["Paths"]), project, {decalExtent: extent});
        gl.disable(gl.BLEND);
        gl.enable(gl.DEPTH_TEST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return draw.count;
    }

    function reflectionResolution() {
        return budget <= 64 ? 384 : budget <= 128 ? 640 : budget <= 256 ? 896 : 1280;
    }

    function freeReflection() {
        if (!reflectionTarget) return;
        gl.deleteFramebuffer(reflectionTarget.framebuffer);
        gl.deleteTexture(reflectionTarget.colour);
        gl.deleteRenderbuffer(reflectionTarget.depth);
        reflectionTarget = undefined;
    }

    function beginReflection(width, height) {
        const scale = Math.min(0.60, reflectionResolution() / Math.max(width, height));
        const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
        if (reflectionTarget?.width !== w || reflectionTarget?.height !== h) {
            freeReflection();
            const colour = gl.createTexture();
            gl.activeTexture(gl.TEXTURE15);
            gl.bindTexture(gl.TEXTURE_2D, colour);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            const depth = gl.createRenderbuffer();
            gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
            gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
            gl.bindRenderbuffer(gl.RENDERBUFFER, null);
            const framebuffer = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colour, 0);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
            gl.bindTexture(gl.TEXTURE_2D, null);
            gl.activeTexture(gl.TEXTURE0);
            reflectionTarget = { colour, depth, framebuffer, width: w, height: h, bytes: w * h * 6 };
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                freeReflection();
                return undefined;
            }
        }
        // The colour attachment must not be sampled during its own pass.
        gl.activeTexture(gl.TEXTURE15);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, reflectionTarget.framebuffer);
        gl.viewport(0, 0, w, h);
        gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.frontFace(gl.CW);
        return reflectionTarget;
    }

    function endReflection() {
        gl.frontFace(gl.CCW);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function drawLand(view, tiles, { groundMix, showRoads, showPaths, nearRoads, roadRadius, useRoadMeshes, projectedPaths }) {
        gl.useProgram(program);
        project(uniforms, view);
        gl.bindTexture(gl.TEXTURE_2D, roadTexture);
        gl.uniform2f(uniforms.mapOrigin, map.minX, map.minZ);
        gl.uniform1f(uniforms.mapSize, map.size);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, ground?.texture ?? emptyGround);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, ground?.regions ?? roadTexture);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, pathTexture ?? roadTexture);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, ground?.maskTexture ?? roadTexture);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, ground?.fieldTexture ?? roadTexture);
        gl.uniform1i(uniforms.hasFieldMask, !!ground?.fieldTexture);
        if (ground?.fieldTexture) gl.uniform4fv(uniforms.fieldBounds, ground.field.bounds);
        gl.activeTexture(gl.TEXTURE8);
        gl.bindTexture(gl.TEXTURE_2D, pathProjection?.colour ?? roadTexture);
        gl.activeTexture(gl.TEXTURE9);
        gl.bindTexture(gl.TEXTURE_2D, ground?.grassTexture ?? roadTexture);
        gl.uniform1i(uniforms.hasGrassCover, !!ground?.grassTexture && element("ground").checked);
        gl.uniform1f(uniforms.grassLayer, ground?.field ? 8 : 2);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(uniforms.showPaths, !!showPaths);
        gl.uniform1i(uniforms.hasPathFootprints, !!pathTexture);
        gl.uniform1i(uniforms.hasTerrainMask, !!ground?.hasSurfaceMask);
        gl.uniform1i(uniforms.hasSnowCover, !!ground?.hasSnow);
        gl.uniform1f(uniforms.materialBlend, ground?.texture ? groundMix : 0);
        gl.uniform1i(uniforms.hasGroundMaterials, !!ground?.texture && element("ground").checked);
        gl.uniform1i(uniforms.showRoads, map.mask && showRoads);
        gl.uniform3fv(uniforms.footprintColour, !camera.top && nearRoads ? [0.37, 0.33, 0.28] : [1, 0.82, 0.57]);
        gl.uniform2f(uniforms.roadFocus, camera.x, camera.z);
        gl.uniform1f(uniforms.roadMeshRadius, roadRadius);
        gl.uniform1f(uniforms.pathProjectionExtent, projectedPaths);
        gl.uniform1i(uniforms.roadMesh, 0);
        gl.uniform1i(uniforms.showTiles, !view.mirrored && element("detail").checked);
        const selected = new Set(tiles.map(([x, z, size]) => tileKey(x, z, size)));
        for (const [x, z, size] of tiles) drawTerrainTile(x, z, size, selected);
        if (useRoadMeshes) drawRoadMeshes(roadRadius);
    }

    function draw() {
        pendingFrame = 0;
        if (!map) return;
        updateArea();
        const { width: cssWidth, height: cssHeight } = canvas.getBoundingClientRect();
        if (!cssWidth || !cssHeight) return;
        const ratio = Math.min(devicePixelRatio || 1,
            Math.min(maxViewportWidth, maxRenderbuffer) / cssWidth,
            Math.min(maxViewportHeight, maxRenderbuffer) / cssHeight);
        const width = Math.max(1, Math.round(cssWidth * ratio));
        const height = Math.max(1, Math.round(cssHeight * ratio));
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        gl.viewport(0, 0, width, height);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(program);
        gl.bindTexture(gl.TEXTURE_2D, roadTexture);
        gl.uniform1i(uniforms.roadMesh, 0);
        gl.activeTexture(gl.TEXTURE12);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, holeTexture?.texture ?? emptyGround);
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(uniforms.holeTileCount, map.holes.length);
        if (holeTexture) gl.uniform3fv(uniforms.holeTiles, holeTexture.bounds);
        gl.uniform1i(uniforms.portalCount, map.portals.length / 16);
        const [halfWidth, halfHeight] = extents(width, height);
        const { right, up, outward } = cameraAxes();
        const focusHeight = (!camera.top && camera.height != null) ? camera.height : readHeight(camera.x, camera.z);
        const eyeDistance = camera.top ? 0 : halfHeight / halfFov;
        const view = { halfWidth, halfHeight, right, up, outward, focusHeight, eyeDistance,
            aspect: width / height, near: Math.max(0.5, Math.min(24, eyeDistance / 150)) };
        lighting.setTime(timeOfDay);
        lighting.selectLocalLights([camera.x, focusHeight, camera.z], view, camera.extent);
        const pixelSize = Math.max(2 * halfWidth / width, 2 * halfHeight / height);
        const showRoads = element("roads").checked;
        const showPaths = (map.paths || map.detailedPaths) && element("paths").checked;
        const quality = Math.max(0.55, Math.min(1.35, Math.sqrt(budget / 256)));
        const nearSurfaces = camera.extent <= 1500 && (!camera.top || camera.extent <= 2300 * quality);
        const nearRoads = showRoads && (map.roadMeshes || map.detailedRoads) && nearSurfaces;
        const useRoadMeshes = nearRoads && !map.detailedRoads;
        const roadRadius = nearRoads ? Math.min(2300, Math.hypot(halfWidth, halfHeight) * 1.7, (camera.extent * 2.7 + 320) * quality) : 0;
        map.heightStream?.requestNear(camera.x, camera.z, camera.extent, roadRadius);
        const tiles = selectTiles(view, pixelSize, roadRadius);
        const groundEnabled = ground && element("ground").checked;
        const groundMix = groundEnabled ? Math.min(1, Math.max(0, (2300 * quality - camera.extent) / 850)) : 0;
        if (groundEnabled && !ground.loading) void loadGroundTextures(ground);
        const rocks = element("rocks").checked;
        const buildings = element("buildings").checked;
        const foliage = element("foliage").checked;
        const now = performance.now();
        const hasWind = scenery && foliage && element("wind").checked && !camera.top && camera.extent < 900 && !document.hidden;
        const animate = element("motion").checked && !document.hidden;
        const hasMotion = scenery?.hasMotion && animate;
        const waterVisible = scenery && element("water").checked;
        const waterMotion = animate && waterVisible && !camera.top && camera.extent < 1600;
        const animateSpray = waterMotion && spray?.nearby(camera);
        const motionTime = (now - map.openedAt) / 1000;
        const wind = hasWind ? now / 1000 : 0;
        const cover = coverInstances(quality);
        const moving = scenery?.movingInstances(hasMotion ? motionTime : 0) ?? [];
        const instances = moving.length || previewInstances.length ? [...cover, ...moving, ...previewInstances] : cover;
        const visible = new Set();
        if (buildings) visible.add("Buildings");
        if (foliage) visible.add("Foliage");
        if (rocks) for (const group of ["Rocks", "Structures", "Lots", "Vehicles"]) visible.add(group);
        const daylight = map.hasDaylight && element("daylight").checked;
        // Let the ground overlays queue their assets before the scenery shadow
        // pass fills the shared request slots for this frame.
        const pathExtent = showPaths && map.detailedPaths && nearSurfaces ? Math.min(1800, Math.hypot(halfWidth, halfHeight) * 1.4) : 0;
        const pathCount = pathExtent ? projectPaths(view, pathExtent, quality) : 0;
        const shadowView = map.hasDaylight && lighting.sunAboveHorizon && element("shadows").checked && scenery && !camera.top && camera.extent < 1050 &&
            lighting.beginShadows(camera.x, focusHeight, camera.z, Math.max(220, camera.extent * 1.85));
        if (shadowView) {
            gl.useProgram(program);
            project(uniforms, shadowView.view, true);
            gl.activeTexture(gl.TEXTURE3);
            gl.bindTexture(gl.TEXTURE_2D, pathTexture ?? roadTexture);
            gl.activeTexture(gl.TEXTURE4);
            gl.bindTexture(gl.TEXTURE_2D, ground?.maskTexture ?? roadTexture);
            gl.activeTexture(gl.TEXTURE0);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(0.4, 1.0);
            for (const [x, z, size] of selectTiles(shadowView.view, shadowView.pixelSize, roadRadius)) drawTerrainTile(x, z, size);
            gl.disable(gl.POLYGON_OFFSET_FILL);
            scenery.draw(shadowView.view, camera, shadowView.pixelSize, quality, visible, project, {cover: instances, casting: true, wind});
            lighting.finishShadows();
        } else lighting.withoutShadows();
        const land = { groundMix, showRoads, showPaths, nearRoads, roadRadius, useRoadMeshes, projectedPaths: pathCount ? pathExtent : 0 };
        if (showRoads && nearSurfaces) visible.add("Roads");
        const waterHeight = waterVisible && daylight && !camera.top && camera.extent < 900 ? scenery.reflectionHeight(camera, view) : undefined;
        let reflection;
        if (waterHeight != null) {
            const target = beginReflection(width, height);
            if (target) {
                const mirrorAxis = ([x, y, z]) => [x, -y, z];
                const mirrored = { ...view, focusHeight: 2 * waterHeight - focusHeight, waterHeight, mirrored: true,
                    right: mirrorAxis(right), up: mirrorAxis(up), outward: mirrorAxis(outward) };
                const reflectedPixel = Math.max(2 * halfWidth / target.width, 2 * halfHeight / target.height);
                const reflectedTiles = selectTiles(mirrored, reflectedPixel, roadRadius);
                drawLand(mirrored, reflectedTiles, land);
                scenery.draw(mirrored, camera, reflectedPixel, quality, visible, project, {cover: instances, wind});
                endReflection();
                reflection = { colour: target.colour, viewport: [width, height] };
                view.waterHeight = waterHeight;
            }
        }
        gl.viewport(0, 0, width, height);
        lighting.drawSky(view, halfFov, daylight);
        drawLand(view, tiles, land);
        const roadDisplay = nearRoads ? "Stock road meshes near the camera." : "Road footprints are shown at map scale.";
        if (roadDisplay !== previousRoadDisplay) {
            element("road-display").textContent = roadDisplay;
            previousRoadDisplay = roadDisplay;
        }
        let smallest = Infinity, largest = 0;
        for (const [x, z, size] of tiles) {
            smallest = Math.min(smallest, size / divisions);
            largest = Math.max(largest, size / divisions);
        }
        let waterDrawn = false;
        if (scenery) {
            if (waterVisible) visible.add("Water");
            const draw = scenery.draw(view, camera, pixelSize, quality, visible, project, {cover: instances, reflection, wind,
                selection: previewHighlight,
                waterTime: waterMotion ? motionTime : 0});
            waterDrawn = !!draw.counts.Water;
            const status = element("scenery-display");
            status.dataset.instances = draw.count;
            if (editorPreview) status.dataset.selected = draw.selected ?? 0;
            status.dataset.levels = draw.levels.join(",");
            status.dataset.triangles = draw.triangles;
            status.dataset.roadDetail = draw.roadDetailParts ?? 0;
            status.dataset.ground = groundEnabled && ground.texture ? (groundMix ? "stock" : "regional") : "map";
            status.dataset.cover = cover.length;
            status.dataset.groups = JSON.stringify({ ...draw.counts, Paths: pathCount });
            status.dataset.shadows = shadowView ? "on" : "off";
            status.dataset.localLights = lighting.activeLocalLights;
            status.dataset.reflection = reflection ? `${reflectionTarget.width}x${reflectionTarget.height}` : "sky";
            const { pending, missing } = scenery.streamStatus;
            status.dataset.pending = pending;
            status.textContent = draw.count ? `${draw.count.toLocaleString()} objects · mesh LODs ${draw.levels.join(", ")}`
                : pending ? "Loading nearby scenery…" : "Zoom in to see nearby scenery.";
            if (missing) status.textContent += ` · ${missing} unavailable. Reload to retry.`;
        }
        const sprayCount = animateSpray ? spray.draw(view, camera, motionTime, project) : 0;
        if ((hasWind || (waterMotion && waterDrawn) || animateSpray || (hasMotion && !camera.top && camera.extent < 1600)) && motionTimer === undefined) {
            motionTimer = setTimeout(() => {
                motionTimer = undefined;
                if (!document.hidden) scheduleDraw();
            }, 42);
        }
        const effects = postEffects?.draw({view, halfFov, sun: daylight && lighting.lensSun, width, height,
            map, camera, minutes: timeOfDay, enabled: element("effects").checked, budget});
        const gpuMiB = (terrainCache.bytes + roadCache.bytes + indices.byteLength + roadTextureBytes + pathBytes + lighting.bytes +
            (pathProjection ? pathProjectionBytes : 0) +
            (reflectionTarget?.bytes ?? 0) +
            (holeTexture?.bytes ?? 0) +
            (ground?.bytes ?? 0) + (scenery?.bytes ?? 0) + (postEffects?.bytes ?? 0) + (spray?.bytes ?? 0)) / bytesPerMiB;
        const grid = !tiles.length ? "No terrain in view" : smallest === largest ?
            `${smallest} m mesh spacing` : `${smallest}–${largest} m mesh spacing`;
        const stats = element("stats");
        stats.dataset.terrainReady = map.tiles.size;
        stats.dataset.colourGrade = effects?.shade ? "on" : "off";
        stats.dataset.sunFlare = effects?.flare ? "on" : "off";
        stats.dataset.spray = sprayCount;
        stats.textContent = `${tiles.length} drawn tiles · ${grid} · ${gpuMiB.toFixed(1)} of ${budget} MiB map budget`;
        if (map.heightStream?.missing) stats.textContent += " · Some terrain detail could not load.";
    }

    function drawTerrainTile(x, z, size, selected) {
        const buffer = terrainCache.get(tileKey(x, z, size), () => terrainVertices(x, z, size));
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.enableVertexAttribArray(1);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
        gl.uniform2f(uniforms.tileOrigin, x, z);
        gl.uniform1f(uniforms.tileSize, size);
        const nearOpening = map.holes.some(({tile: [left, bottom, length]}) =>
            x <= left + length && x + size >= left && z <= bottom + length && z + size >= bottom);
        gl.uniform1i(uniforms.terrainMayHaveHoles, nearOpening);
        gl.drawElements(gl.TRIANGLES, terrainIndexCount, gl.UNSIGNED_SHORT, 0);
        if (!selected || nearOpening) return;
        const adjacent = [[x, z - size], [x + size, z], [x, z + size], [x - size, z]];
        for (const [i, [nx, nz]] of adjacent.entries()) {
            if (!selected.has(tileKey(nx, nz, size))) {
                const count = divisions * 6;
                gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, Uint16Array.BYTES_PER_ELEMENT * (terrainIndexCount + i * count));
            }
        }
    }

    function drawRoadMeshes(radius) {
        gl.uniform1i(uniforms.roadMesh, 1);
        gl.disableVertexAttribArray(1);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(-1, -1);
        const { tiles, bytes } = map.roadMeshes;
        for (const { x, z, count, offset } of tiles) {
            // Road triangles are assigned by centroid and can extend outside their tile.
            const dx = Math.max(x - camera.x, camera.x - x - 512, 0);
            const dz = Math.max(z - camera.z, camera.z - z - 512, 0);
            if (Math.hypot(dx, dz) > radius + 512) continue;
            const buffer = roadCache.get(offset, () => bytes.subarray(offset, offset + count * 12));
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
            gl.drawArrays(gl.TRIANGLES, 0, count);
        }
        gl.disable(gl.POLYGON_OFFSET_FILL);
    }

    function scheduleDraw() {
        if (!pendingFrame) pendingFrame = requestAnimationFrame(draw);
    }

    function fit() {
        if (!map) return;
        camera.height = null;
        camera.x = (map.minX + map.maxX) / 2;
        camera.z = (map.minZ + map.maxZ) / 2;
        camera.extent = map.size * (camera.top ? 0.54 : 0.78);
        scheduleDraw();
    }

    function setView(top) {
        camera.top = top;
        element("top").setAttribute("aria-pressed", top);
        element("orbit").setAttribute("aria-pressed", !top);
        element("controls").textContent = top
            ? "Drag to pan · Scroll to zoom" : "Left-drag to orbit · Right-drag to pan · Scroll to zoom";
        if (editorPreview) updateEditorHelp();
        scheduleDraw();
    }

    function applyViewLink() {
        if (!map || !location.hash.startsWith("#view=")) return false;
        const fields = location.hash.slice(6).split(",");
        if (fields.some(value => value.trim() === "")) return false;
        return applyView(fields.map(Number));
    }

    function applyView(view) {
        if (view.length < 5 || view.length > 6) return false;
        const [x, z, extent, yaw, pitch, height] = view;
        if (!view.every(Number.isFinite) || x < map.minX || x > map.maxX ||
            z < map.minZ || z > map.maxZ || extent < 12 || extent > map.size ||
            pitch < 0.12 || pitch > 1.48 || (height != null && Math.abs(height) > 4000)) return false;
        Object.assign(camera, { x, z, extent, yaw, pitch, height });
        setView(false);
        return true;
    }
    window.addEventListener("hashchange", applyViewLink);

    if (editorPreview) {
        window.addEventListener("message", (event) => {
            if (event.source !== window.parent || event.origin !== location.origin) return;
            const data = event.data;
            if (data?.type === "mapsim-focus") {
                focusPreview(data.position);
            } else if (data?.type === "mapsim-stop-grab") {
                editorMove = undefined;
                updateEditorHelp();
            } else if (data?.type === "mapsim-project" && Array.isArray(data.objects)) {
                // Keep the editor's row indices even when a mesh cannot be previewed.
                previewObjects = data.objects.map(row => Array.isArray(row) && row.length === 13 &&
                    typeof row[0] === "string" && row.slice(1).every(Number.isFinite) ? row : null);
                previewSelected = Array.isArray(data.selected)
                    ? data.selected.filter(index => Number.isInteger(index) && index >= 0 && index < previewObjects.length)
                    : [];
                const changedProject = data.project !== previewProject;
                previewProject = data.project;
                previewRevision = data.revision;
                previewBounds = Array.isArray(data.bounds) ? data.bounds : [];
                if (changedProject) editorMove = undefined;
                updateEditorHelp();
                updateEditorPreview(changedProject);
            }
        });
        window.parent.postMessage({ type: "mapsim-ready" }, location.origin);
    }

    function move(dx, dz) {
        camera.x = Math.max(map.minX, Math.min(map.maxX, camera.x + dx));
        camera.z = Math.max(map.minZ, Math.min(map.maxZ, camera.z + dz));
    }

    function zoom(factor, x = 0, z = 0) {
        const previous = camera.extent;
        camera.extent = Math.min(map.size * 1.15, Math.max(camera.top ? 30 : 12, previous * factor));
        if (camera.top) move(x * (previous - camera.extent), z * (previous - camera.extent));
        scheduleDraw();
    }

    function pauseTime() {
        clearInterval(timePlayback);
        timePlayback = 0;
        element("play-time").textContent = "Play";
    }
    element("world-time").addEventListener("input", (event) => {
        if (!event.target.value) return;
        pauseTime();
        const [hour, minute] = event.target.value.split(":").map(Number);
        timeOfDay = hour * 60 + minute;
        scheduleDraw();
    });
    element("play-time").addEventListener("click", () => {
        if (timePlayback) { pauseTime(); return; }
        element("play-time").textContent = "Pause";
        timePlayback = setInterval(() => {
            if (document.hidden) return;
            timeOfDay = (timeOfDay + 5) % 1440;
            const hour = String(Math.floor(timeOfDay / 60)).padStart(2, "0");
            const minute = String(timeOfDay % 60).padStart(2, "0");
            element("world-time").value = `${hour}:${minute}`;
            scheduleDraw();
        }, 500);
    });
    element("top").addEventListener("click", () => setView(true));
    element("orbit").addEventListener("click", () => setView(false));
    element("fit").addEventListener("click", fit);
    element("roads").addEventListener("change", scheduleDraw);
    element("detail").addEventListener("change", scheduleDraw);
    for (const control of ["ground", "buildings", "foliage", "wind", "motion", "rocks", "water", "paths", "scatter", "daylight", "shadows", "effects"])
        element(control).addEventListener("change", scheduleDraw);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleDraw(); });
    for (const [place, extent, yaw = 0, pitch = 0.74] of [
        ["cloverleaf", 410], ["gullwing", 230], ["grandPeak", 50, -2.90, 0.21], ["lastStallion", 280, 2.65, 0.44]
    ]) {
        element(place).addEventListener("click", () => {
            if (!map?.[place]) return;
            [camera.x, camera.z] = map[place];
            camera.height = null;
            camera.extent = extent;
            camera.yaw = yaw;
            camera.pitch = pitch;
            setView(false);
        });
    }

    function updateEditorHelp() {
        element("controls").textContent = editorMove?.kind === "key"
            ? "Move · X/Y/Z axis · Enter to place · Esc to cancel"
            : "Click to select · Drag to move · Middle-drag to orbit";
    }

    // Invert the same view projection used for the terrain and object meshes.
    function editorRay(point) {
        const rect = canvas.getBoundingClientRect();
        const x = (point.x - rect.left) * 2 / rect.width - 1;
        const y = 1 - (point.y - rect.top) * 2 / rect.height;
        const [halfWidth, halfHeight] = extents(rect.width, rect.height);
        const { right, up, outward } = cameraAxes();
        const focus = [camera.x, (!camera.top && camera.height != null) ? camera.height : readHeight(camera.x, camera.z), camera.z];
        const eye = halfHeight / halfFov;
        const scale = 2 * halfHeight / rect.height;
        const offset = right.map((v, i) => v * x * halfWidth + up[i] * y * halfHeight);
        return camera.top
            ? { origin: focus.map((v, i) => v + offset[i] + outward[i] * map.size), dir: outward.map(v => -v), scale }
            : { origin: focus.map((v, i) => v + outward[i] * eye), dir: outward.map((v, i) => offset[i] / eye - v), scale };
    }

    function rayBox(ray, row, box) {
        const relative = ray.origin.map((v, i) => v - row[10 + i]);
        let from = 0, to = Infinity;
        for (let i = 0; i < 3; i++) {
            const basis = row.slice(1 + i * 3, 4 + i * 3);
            const project = v => v.reduce((sum, value, j) => sum + value * basis[j], 0);
            const origin = project(relative), dir = project(ray.dir);
            if (Math.abs(dir) < 1e-9) {
                if (origin < box[i] || origin > box[i + 3]) return Infinity;
                continue;
            }
            const a = (box[i] - origin) / dir, b = (box[i + 3] - origin) / dir;
            from = Math.max(from, Math.min(a, b));
            to = Math.min(to, Math.max(a, b));
            if (from > to) return Infinity;
        }
        return from;
    }

    function pickPlacement(point) {
        const ray = editorRay(point);
        let nearest = Infinity, selected = -1;
        previewMatched.forEach((row, index) => {
            const bounds = previewBounds[index];
            if (!row || !bounds?.every(Number.isFinite) || bounds.length !== 6) return;
            const distance = rayBox(ray, row, bounds);
            if (distance < nearest) {
                nearest = distance;
                selected = index;
            }
        });
        return selected;
    }

    function groundPoint(ray, height) {
        const t = (height - ray.origin[1]) / ray.dir[1];
        if (!Number.isFinite(t) || t < 0 || Math.abs(ray.dir[1]) < 0.025) return null;
        return [ray.origin[0] + t * ray.dir[0], ray.origin[2] + t * ray.dir[2]];
    }

    function startEditorMove(kind, index, point, pointerId) {
        const height = previewObjects[index][11];
        const ray = editorRay(point);
        editorMove = { kind, pointerId, height, point, scale: ray.scale, ground: groundPoint(ray, height) };
        sendEditor("mapsim-edit-start", { kind, index: kind === "drag" ? index : undefined });
        updateEditorHelp();
    }

    function moveEditorObject(point) {
        const move = editorMove;
        if (move.kind === "drag" && !move.moved && Math.hypot(point.x - move.point.x, point.y - move.point.y) < 3) return;
        move.moved = true;
        const current = groundPoint(editorRay(point), move.height);
        const [dx, dz] = current && move.ground ? current.map((v, i) => v - move.ground[i]) : [0, 0];
        sendEditor("mapsim-move", { delta: [dx, (move.point.y - point.y) * move.scale, dz] });
    }

    function stopEditorMove(commit) {
        if (!editorMove) return;
        editorMove = undefined;
        sendEditor("mapsim-edit-end", { commit });
        updateEditorHelp();
    }

    let editorPointer;

    canvas.addEventListener("pointerdown", (event) => {
        if (!map || ![0, 1, 2].includes(event.button) || drag) return;
        event.preventDefault();
        canvas.focus({ preventScroll: true });
        if (editorPreview) {
            if (editorMove) {
                stopEditorMove(event.button === 0);
                return;
            }
            if (event.button === 0 && event.pointerType !== "touch") {
                const point = { x: event.clientX, y: event.clientY };
                const index = pickPlacement(point);
                const extend = event.shiftKey || event.ctrlKey;
                if (index >= 0 && !extend) {
                    startEditorMove("drag", index, point, event.pointerId);
                    canvas.setPointerCapture(event.pointerId);
                    return;
                }
                sendEditor("mapsim-edit-start", { index, extend });
                if (extend) return;
            }
        }
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
    });
    window.addEventListener("pointermove", (event) => {
        if (editorPreview && (event.target === canvas || editorMove)) {
            editorPointer = { x: event.clientX, y: event.clientY };
        }
        if (editorMove && (editorMove.pointerId === event.pointerId || editorMove.kind === "key")) {
            moveEditorObject(editorPointer);
            return;
        }
        if (!drag || drag.id !== event.pointerId) return;
        if (event.buttons === 0) {
            drag = null;
            return;
        }
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        drag.x = event.clientX;
        drag.y = event.clientY;
        if (camera.top || event.pointerType === "touch" || (event.buttons & (editorPreview ? 2 : 6)) || event.shiftKey) {
            const scale = 2 * camera.extent / Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight));
            const yaw = camera.top ? 0 : camera.yaw;
            const cos = Math.cos(yaw), sin = Math.sin(yaw);
            const groundY = camera.top ? dy : dy / Math.sin(camera.pitch);
            move((-dx * cos - groundY * sin) * scale, (dx * sin - groundY * cos) * scale);
        } else {
            camera.yaw -= dx * 0.007;
            camera.pitch = Math.max(0.12, Math.min(1.48, camera.pitch + dy * 0.007));
        }
        scheduleDraw();
    });
    const endDrag = (event) => {
        if (drag?.id === event.pointerId) drag = null;
        if (editorMove?.pointerId === event.pointerId) stopEditorMove(event.type === "pointerup");
    };
    window.addEventListener("pointerup", endDrag);
    canvas.addEventListener("lostpointercapture", endDrag);
    canvas.addEventListener("pointerleave", () => { if (!editorMove) editorPointer = undefined; });
    window.addEventListener("blur", () => { drag = null; stopEditorMove(false); });
    canvas.addEventListener("contextmenu", (event) => { if (map) event.preventDefault(); });
    canvas.addEventListener("wheel", (event) => {
        if (!map) return;
        event.preventDefault();
        if (editorMove) return;
        const rect = canvas.getBoundingClientRect();
        const base = Math.max(1, Math.min(rect.width, rect.height));
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
        const delta = Math.max(-240, Math.min(240, event.deltaY * unit));
        zoom(Math.exp(delta * 0.002), (event.clientX - rect.left - rect.width / 2) * 2 / base,
            (event.clientY - rect.top - rect.height / 2) * 2 / base);
    }, { passive: false });
    canvas.addEventListener("keydown", (event) => {
        if (!map) return;
        const key = event.key.toLowerCase();
        if (editorMove) {
            if (key === "escape" || key === "enter") stopEditorMove(key === "enter");
            else if (["x", "y", "z"].includes(key) && !event.repeat) sendEditor("mapsim-grab-axis", { key });
            event.preventDefault();
            return;
        }
        if (editorPreview && (event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
            sendEditor("mapsim-history", { redo: key === "y" || event.shiftKey });
            event.preventDefault();
            return;
        }
        if (editorPreview && key === "g" && previewSelected.length) {
            const rect = canvas.getBoundingClientRect();
            startEditorMove("key", previewSelected[0], editorPointer ?? {
                x: rect.left + rect.width / 2, y: rect.top + rect.height / 2
            });
            event.preventDefault();
            return;
        }
        const distance = camera.extent / 8;
        const arrows = { ArrowLeft: [-distance, 0], ArrowRight: [distance, 0],
            ArrowUp: [0, -distance], ArrowDown: [0, distance] };
        if (arrows[event.key]) move(...arrows[event.key]);
        else if (event.key === "+" || event.key === "=") zoom(0.8);
        else if (event.key === "-") zoom(1.25);
        else return;
        event.preventDefault();
        scheduleDraw();
    });
    canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        element("error").textContent = "The graphics context was lost. Reload the page to reopen the map.";
    });
    new ResizeObserver(scheduleDraw).observe(canvas);
    function watchPixelRatio() {
        matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => {
            watchPixelRatio();
            scheduleDraw();
        }, { once: true });
    }
    watchPixelRatio();

    function applyBudget() {
        const total = budget * bytesPerMiB;
        const terrainLimit = Math.floor(total * 0.12);
        const roadLimit = map?.roadMeshes && !map.detailedRoads ? Math.floor(total * 0.10) : 0;
        terrainCache.setLimit(terrainLimit);
        roadCache.setLimit(roadLimit);
        freeReflection();
        scenery?.setLimit(total - terrainLimit - roadLimit - roadTextureBytes - pathBytes -
            (map?.detailedPaths ? pathProjectionBytes : 0) -
            (scenery?.hasReflectiveWater ? reflectionResolution() ** 2 * 6 : 0) -
            (holeTexture?.bytes ?? 0) -
            (lighting?.reserve ?? 0) - (postEffects?.reserve(budget) ?? 0) - (spray?.bytes ?? 0) - indices.byteLength -
            (ground ? (budget < 128 ? 4.5 : ground.field ? 14 : 11) * bytesPerMiB + ground.baseBytes : 0));
        if (ground?.texture && (budget < 128 ? 256 : 512) !== ground.size) {
            gl.deleteTexture(ground.texture);
            if (ground.fieldTexture) gl.deleteTexture(ground.fieldTexture);
            ground.texture = undefined;
            ground.fieldTexture = undefined;
            ground.loading = false;
            ground.bytes = ground.baseBytes;
        }
        scheduleDraw();
    }
    applyBudget();

    const rendererInfo = gl.getExtension("WEBGL_debug_renderer_info");
    if (rendererInfo) element("renderer").textContent = gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL);
    else element("renderer").textContent = "The browser did not report the active adapter.";
    const settings = element("settings");
    element("settings-open").addEventListener("click", () => {
        element("memory").value = budget;
        element("adapter").value = adapter;
        settings.showModal();
    });
    element("settings-cancel").addEventListener("click", () => settings.close());
    element("graphics-settings").addEventListener("submit", (event) => {
        event.preventDefault();
        const nextBudget = Number(element("memory").value);
        const nextAdapter = element("adapter").value;
        if (!allowedBudgets.includes(nextBudget) || !allowedAdapters.includes(nextAdapter)) return;
        try { localStorage.setItem("redview-world-graphics", JSON.stringify({ budget: nextBudget, adapter: nextAdapter })); } catch {}
        const url = new URL(location.href);
        const settingsHash = new URLSearchParams({ budget: nextBudget, adapter: nextAdapter });
        url.hash = settingsHash.toString();
        if (nextAdapter !== adapter) {
            location.replace(url.href);
            location.reload();
            return;
        }
        history.replaceState(null, "", url);
        budget = nextBudget;
        applyBudget();
        settings.close();
    });

    const showError = (error) => { element("error").textContent = error.message; };
    async function readGzip(assets, path, options) {
        const response = await assets.read(path, options);
        if (!response.ok) throw new Error("The map release is incomplete.");
        return new Response(response.body.pipeThrough(new DecompressionStream("gzip")));
    }

    function releaseFolder(manifest) {
        const { release } = manifest ?? {};
        if (typeof release !== "string" || !/^[a-f0-9]{32}$/.test(release)) {
            throw new Error("The map release is invalid.");
        }
        return `releases/${release}/`;
    }

    function localAssets(find) {
        const images = new Map();
        return {
            async read(path, { signal } = {}) {
                signal?.throwIfAborted();
                const file = find(path);
                return file ? new Response(file) : new Response(null, { status: 404 });
            },
            imageUrl(path) {
                const file = find(path);
                if (!file) return null;
                if (!images.has(path)) images.set(path, URL.createObjectURL(file));
                return images.get(path);
            },
            close() {
                for (const url of images.values()) URL.revokeObjectURL(url);
                images.clear();
            }
        };
    }

    async function openMapFile(file) {
        // The header gives the size of an index of [path, byte length] rows.
        // The indexed payloads immediately follow it in the same order.
        const header = await file.slice(0, 12).arrayBuffer();
        if (header.byteLength !== 12 || new TextDecoder().decode(header.slice(0, 8)) !== "RVWMAP01") {
            throw new Error("This file is not a Redview map package.");
        }
        const indexEnd = 12 + new DataView(header).getUint32(8, true);
        if (indexEnd > Math.min(file.size, 4 * 1024 ** 2)) throw new Error("The map package index is invalid.");
        const index = JSON.parse(await file.slice(12, indexEnd).text());
        if (!Array.isArray(index) || index.length > 65535) throw new Error("The map package index is invalid.");
        const files = new Map();
        let offset = indexEnd;
        for (const row of index) {
            if (!Array.isArray(row) || row.length !== 2) throw new Error("The map package index is invalid.");
            const [path, size] = row;
            if (typeof path !== "string" || !/^(?:catalogue\.json\.gz|heights\.bin\.gz|height\/[a-f0-9]{32}\.gz|mesh\/[a-f0-9]{32}\.bin|texture\/[a-f0-9]{32}\.png)$/.test(path) ||
                !Number.isSafeInteger(size) || size < 1 || size > file.size - offset || files.has(path)) {
                throw new Error("The map package index is invalid.");
            }
            files.set(path, { start: offset, end: offset + size });
            offset += size;
        }
        if (offset !== file.size || !files.has("catalogue.json.gz") || !files.has("heights.bin.gz")) {
            throw new Error("The map package is incomplete.");
        }
        return localAssets(path => {
            const range = files.get(path);
            if (!range) return null;
            return file.slice(range.start, range.end, path.endsWith(".png") ? "image/png" : "");
        });
    }

    async function openStream(getAssets) {
        const generation = ++loadGeneration;
        if (!map) element("coverage").textContent = "Loading terrain…";
        element("error").textContent = "";
        let assets;
        try {
            assets = await getAssets();
            if (generation !== loadGeneration) return;
            const [data, heightData] = await Promise.all([
                readGzip(assets, "catalogue.json.gz").then(response => response.json()),
                readGzip(assets, "heights.bin.gz").then(response => response.arrayBuffer())
            ]);
            if (generation === loadGeneration) openMap(data, { heightBytes: new Uint8Array(heightData), assets });
        } catch (error) {
            if (generation === loadGeneration) {
                if (!map) element("coverage").textContent = "Choose a Redview export to open the map.";
                showError(error);
                if (editorPreview && !map) sendEditor("mapsim-error");
            }
        } finally {
            if (map?.assets !== assets) assets?.close?.();
        }
    }

    const hosted = document.querySelector('meta[name="redview-map-manifest"]');
    function openHostedMap() {
        return openStream(async () => {
            const url = new URL(hosted.content, location.href);
            if (!/^https?:$/.test(url.protocol) || url.origin !== location.origin) {
                throw new Error("Open the streamed map from its web server.");
            }
            const manifest = await fetch(url, { cache: "no-cache", mode: "same-origin" });
            if (!manifest.ok) throw new Error("The map release is unavailable.");
            const base = new URL(releaseFolder(await manifest.json()), url);
            return {
                read: (path, options) => fetch(new URL(path, base), { ...options, mode: "same-origin" }),
                imageUrl: path => new URL(path, base).href
            };
        });
    }

    element("map-folder").addEventListener("change", (event) => {
        const files = Array.from(event.target.files);
        event.target.value = "";
        if (!files.length) return;
        void openStream(async () => {
            const contents = new Map(files.map(file => [file.webkitRelativePath.split("/").slice(1).join("/"), file]));
            const manifest = contents.get("map-release.json");
            if (!manifest || manifest.size > 4096) {
                throw new Error("Choose the export folder that contains map-release.json.");
            }
            const base = releaseFolder(JSON.parse(await manifest.text()));
            return localAssets(path => contents.get(base + path));
        });
    });

    element("map-file").addEventListener("change", async (event) => {
        const file = event.target.files[0];
        event.target.value = "";
        if (!file) return;
        if (/\.redview$/i.test(file.name)) {
            void openStream(() => openMapFile(file));
            return;
        }
        const generation = ++loadGeneration;
        try {
            if (file.name.toLowerCase() === "map-release.json") {
                throw new Error("Use Open map folder and select the folder containing map-release.json.");
            }
            if (file.size > 384 * 1024 ** 2) {
                throw new Error("This JSON export is too large. Use a .redview map file or open the exported map folder.");
            }
            const data = JSON.parse(await file.text());
            if (generation === loadGeneration) openMap(data);
        } catch (error) {
            if (generation === loadGeneration) showError(error);
        }
    });
    const embedded = element("embedded-map");
    try {
        if (embedded.textContent) {
            const data = JSON.parse(embedded.textContent);
            if (data.scenery?.textures) Object.setPrototypeOf(data.scenery.textures, null);
            for (const block of document.querySelectorAll("script[data-map-part]")) {
                const name = block.dataset.mapPart;
                const portion = JSON.parse(block.textContent);
                if (name === "models") {
                    for (const model of portion) data.scenery.models.push(model);
                } else if (name === "textures") {
                    Object.assign(data.scenery.textures, portion);
                }
                block.remove();
            }
            openMap(data);
        }
    } catch (error) {
        showError(error);
    } finally {
        embedded.remove();
    }
    if (editorPreview && query.get("local") === "1") {
        const localUrl = path => new URL("./data/" + path, location.href).href;
        void openStream(() => ({
            read: (path, options) => fetch(localUrl(path), { ...options, mode: "same-origin" }),
            imageUrl: localUrl
        }));
    }
    if (hosted) {
        const reset = element("open-hosted");
        reset.hidden = !document.querySelector('meta[name="redview-public-demo"]');
        reset.addEventListener("click", openHostedMap);
        void openHostedMap();
    }
})();
