// SPDX-License-Identifier: GPL-3.0-only
"use strict";


function readWorldColourGrade(source, zones, biomes, decode) {
    if (!source) return null;
    const { size, cubes, fallback, areas = {}, districts } = source;
    if (![8, 16, 32].includes(size) || !Array.isArray(cubes) || !cubes.length || cubes.length > 32 ||
        !areas || typeof areas !== "object" || Array.isArray(areas)) throw new Error("Invalid colour grade.");
    const columns = Math.ceil(Math.sqrt(cubes.length));
    const width = size * columns, height = size * Math.ceil(cubes.length / columns);
    const rowBytes = size * 3;
    const pixels = new Uint8Array(width * height * size * 3);
    cubes.forEach((cube, i) => {
        const ordered = decode(cube, size ** 3 * 3);
        const left = (i % columns) * size, bottom = Math.floor(i / columns) * size;
        for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) {
            const start = (z * size + y) * rowBytes;
            pixels.set(ordered.subarray(start, start + rowBytes), ((z * height + bottom + y) * width + left) * 3);
        }
    });
    function readCurve(keys) {
        if (!Array.isArray(keys) || !keys.length || keys.length > 24) throw new Error("Invalid colour grade clock.");
        let previous = -1;
        for (const key of keys) {
            if (!Array.isArray(key) || key.length !== 2 || !key.every(Number.isInteger) ||
                key[0] <= previous || key[0] >= 1440 || key[1] < 0 || key[1] >= cubes.length) {
                throw new Error("Invalid colour grade clock.");
            }
            previous = key[0];
        }
        return keys;
    }
    const defaultCurve = readCurve(fallback);
    const curves = Object.keys(areas).length && zones?.names.map(name => Object.hasOwn(areas, name) ? readCurve(areas[name]) : defaultCurve);
    let districtCurves;
    if (districts) {
        if (!Array.isArray(districts) || districts.length !== 4) throw new Error("Invalid district colour grades.");
        districtCurves = districts.map(readCurve);
    }
    const districtMask = districtCurves && biomes ? decode(biomes, 128 ** 2 * 3) : null;
    return { size, width, height, columns, pixels, defaultCurve, curves, districtCurves, districtMask };
}

function worldGradeWeights(grade, map, camera, minutes, indices, weights) {
    const selected = new Map();
    function add(index, weight) {
        if (weight > 0) selected.set(index, (selected.get(index) ?? 0) + weight);
    }
    function sample(curve, weight) {
        if (curve.length === 1) {
            add(curve[0][1], weight);
            return;
        }
        const next = curve.findIndex(([time]) => time > minutes);
        const after = curve[next < 0 ? 0 : next];
        const before = curve[next <= 0 ? curve.length - 1 : next - 1];
        const span = (after[0] - before[0] + 1440) % 1440;
        const fraction = ((minutes - before[0] + 1440) % 1440) / span;
        add(before[1], weight * (1 - fraction));
        add(after[1], weight * fraction);
    }
    const regional = grade.curves || grade.districtMask ? Math.max(0, Math.min(1, (2800 - camera.extent) / 800)) : 0;
    if (regional) {
        const cell = offset => Math.max(0, Math.min(127, offset * 128 / map.size - 0.5));
        const x = cell(camera.x - map.minX), z = cell(camera.z - map.minZ);
        const u = Math.floor(x), v = Math.floor(z), a = x - u, b = z - v;
        const east = Math.min(127, u + 1), north = Math.min(127, v + 1);
        const cells = [v * 128 + u, v * 128 + east, north * 128 + u, north * 128 + east];
        const factors = [(1 - a) * (1 - b), a * (1 - b), (1 - a) * b, a * b];
        if (grade.curves) {
            for (let i = 0; i < 4; i++) sample(grade.curves[map.zones.cells[cells[i]]], regional * factors[i]);
        } else {
            const mix = [0, 0, 0, 0];
            for (let i = 0; i < 4; i++) {
                const at = cells[i] * 3;
                const rgb = grade.districtMask.subarray(at, at + 3);
                const sum = rgb[0] + rgb[1] + rgb[2];
                for (let j = 0; j < 3; j++) mix[j] += factors[i] * rgb[j] / Math.max(255, sum);
                mix[3] += factors[i] * Math.max(0, 255 - sum) / 255;
            }
            for (let i = 0; i < 4; i++) sample(grade.districtCurves[i], regional * mix[i]);
        }
    }
    if (regional < 1) sample(grade.defaultCurve, 1 - regional);
    let count = 0;
    for (const [index, weight] of selected) {
        indices[count] = index;
        weights[count++] = weight;
    }
    return count;
}

function createWorldPostEffects(gl, grade, compile, scheduleDraw) {
    if (grade && Math.max(grade.width, grade.height) > gl.getParameter(gl.MAX_3D_TEXTURE_SIZE)) throw new Error("This adapter cannot hold the map's colour grades.");
    const program = compile(
        `#version 300 es
        uniform bool probe;
        uniform vec2 sun;
        out vec2 uv;
        void main() {
            uv = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
            gl_Position = probe ? vec4(sun, 0.999998, 1.0) : vec4(uv * 2.0 - 1.0, 0.0, 1.0);
            gl_PointSize = 5.0;
        }`,
        `#version 300 es
        precision highp float;
        uniform bool probe;
        uniform vec2 sun;
        uniform float flare, aspect;
        uniform sampler2D scene;
        uniform highp sampler3D grades;
        uniform vec4 cube;
        uniform int gradeCount, gradeIds[10];
        uniform float gradeWeights[10];
        in vec2 uv;
        out vec4 pixel;
        float corona(vec2 delta, float width) {
            return exp(-dot(delta, delta) / (width * width));
        }
        void main() {
            if (probe) { pixel = vec4(0.0); return; }
            vec2 ratio = vec2(aspect, 1.0);
            vec2 point = (uv * 2.0 - 1.0) * ratio;
            vec2 light = sun * ratio;
            vec2 delta = point - light;
            float halo = corona(delta, 0.31) * 0.055 + corona(delta, 0.085) * 0.12;
            float streak = exp(-abs(delta.y) * 245.0 - abs(delta.x) * 6.5) * 0.075;
            float ghosts = corona(point + light * 0.35, 0.078) * 0.031 + corona(point + light * 0.92, 0.146) * 0.028;
            vec3 glare = flare * ((halo + streak) * vec3(1.0, 0.76, 0.49) + ghosts * vec3(0.38, 0.65, 0.78));
            if (gradeCount == 0) { pixel = vec4(glare, 0.0); return; }
            vec3 samplePoint = clamp(texture(scene, uv).rgb + glare, 0.0, 1.0) * (cube.x - 1.0) + 0.5;
            vec3 graded = vec3(0.0);
            for (int i = 0; i < gradeCount; ++i) {
                float id = float(gradeIds[i]);
                vec2 offset = vec2(mod(id, cube.w), floor(id / cube.w)) * cube.x;
                vec3 at = vec3((samplePoint.xy + offset) / cube.yz, samplePoint.z / cube.x);
                graded += gradeWeights[i] * texture(grades, at).rgb;
            }
            pixel = vec4(graded, 1.0);
        }`);
    const uniforms = Object.fromEntries(["probe", "sun", "flare", "aspect", "scene", "grades", "cube",
        "gradeCount", "gradeIds[0]", "gradeWeights[0]"].map(name => [name, gl.getUniformLocation(program, name)]));
    const vao = gl.createVertexArray();
    const atlas = grade ? gl.createTexture() : null;
    const scene = grade ? gl.createTexture() : null;
    const indices = new Int32Array(10), weights = new Float32Array(10);
    const alpha = gl.getContextAttributes().alpha;
    const copyFormat = alpha ? gl.RGBA : gl.RGB;
    const copyInternalFormat = alpha ? gl.RGBA8 : gl.RGB8;
    const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const gradeBytes = grade ? grade.width * grade.height * grade.size * 4 : 0;
    let copyWidth = 0, copyHeight = 0;
    let query, visible = false, previousView = "", lastProbe = -Infinity, timer;
    function filter(target) {
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (atlas) {
        gl.bindTexture(gl.TEXTURE_3D, atlas);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, grade.width, grade.height, grade.size, 0, gl.RGB, gl.UNSIGNED_BYTE, grade.pixels);
        filter(gl.TEXTURE_3D);
        gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_3D, null);
    }
    function clearProbe() {
        if (query) gl.deleteQuery(query);
        query = undefined;
        visible = false;
        previousView = "";
        clearTimeout(timer);
        timer = undefined;
    }
    return {
        reserve(budget) { return grade ? Math.min(64, budget / 4) * 1024 ** 2 + gradeBytes : 0; },
        get bytes() { return copyWidth * copyHeight * 4 + gradeBytes; },
        draw({ view, halfFov, sun, width, height, map, camera, minutes, enabled, budget }) {
            if (!enabled) { clearProbe(); return; }
            const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
            const depth = sun ? -dot(sun.direction, view.outward) : 0;
            const [sx, sy] = depth > 0 ? [
                dot(sun.direction, view.right) / (depth * halfFov * view.aspect),
                dot(sun.direction, view.up) / (depth * halfFov)
            ] : [2, 2];
            const probe = !!view.eyeDistance && Math.max(Math.abs(sx), Math.abs(sy)) < 0.99;
            const shade = !!grade && width * height * 4 <= Math.min(64, budget / 4) * 1024 ** 2 &&
                width <= maxTextureSize && height <= maxTextureSize;
            if (!shade && scene && copyWidth) {
                gl.bindTexture(gl.TEXTURE_2D, scene);
                gl.texImage2D(gl.TEXTURE_2D, 0, copyInternalFormat, 1, 1, 0, copyFormat, gl.UNSIGNED_BYTE, null);
                copyWidth = copyHeight = 0;
            }
            if (!probe) clearProbe();
            if (!probe && !shade) return;

            gl.useProgram(program);
            gl.uniform1i(uniforms.scene, 0);
            gl.uniform1i(uniforms.grades, 1);
            gl.uniform2f(uniforms.sun, sx, sy);
            gl.uniform1f(uniforms.aspect, view.aspect);
            gl.uniform1i(uniforms.gradeCount, 0);
            if (probe) {
                const key = [camera.x, camera.z, camera.extent, camera.yaw, camera.pitch, view.focusHeight, minutes, width, height].join("/");
                if (key !== previousView) { clearProbe(); previousView = key; lastProbe = -Infinity; }
                if (query && gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
                    visible = !!gl.getQueryParameter(query, gl.QUERY_RESULT);
                    gl.deleteQuery(query);
                    query = undefined;
                }
                if (!query && performance.now() - lastProbe > 150) {
                    query = gl.createQuery();
                    lastProbe = performance.now();
                    gl.uniform1i(uniforms.probe, true);
                    gl.colorMask(false, false, false, false);
                    gl.depthMask(false);
                    gl.bindVertexArray(vao);
                    gl.beginQuery(gl.ANY_SAMPLES_PASSED, query);
                    gl.drawArrays(gl.POINTS, 0, 1);
                    gl.endQuery(gl.ANY_SAMPLES_PASSED);
                    gl.bindVertexArray(null);
                    gl.colorMask(true, true, true, true);
                    gl.depthMask(true);
                }
                if (query && timer === undefined) timer = setTimeout(() => { timer = undefined; scheduleDraw(); }, 24);
            }
            const flare = probe && visible ? sun.strength * Math.min(1, (1 - Math.max(Math.abs(sx), Math.abs(sy))) * 6) : 0;
            if (!shade && !flare) return;

            if (shade) {
                gl.activeTexture(gl.TEXTURE0);
                gl.bindTexture(gl.TEXTURE_2D, scene);
                if (width !== copyWidth || height !== copyHeight) {
                    gl.texImage2D(gl.TEXTURE_2D, 0, copyInternalFormat, width, height, 0, copyFormat, gl.UNSIGNED_BYTE, null);
                    filter(gl.TEXTURE_2D);
                    copyWidth = width;
                    copyHeight = height;
                }
                gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
                gl.activeTexture(gl.TEXTURE1);
                gl.bindTexture(gl.TEXTURE_3D, atlas);
                gl.uniform4f(uniforms.cube, grade.size, grade.width, grade.height, grade.columns);
                gl.uniform1i(uniforms.gradeCount, worldGradeWeights(grade, map, camera, minutes, indices, weights));
                gl.uniform1iv(uniforms["gradeIds[0]"], indices);
                gl.uniform1fv(uniforms["gradeWeights[0]"], weights);
            } else {
                gl.enable(gl.BLEND);
                gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
            }
            gl.uniform1i(uniforms.probe, false);
            gl.uniform1f(uniforms.flare, flare);
            gl.disable(gl.DEPTH_TEST);
            gl.depthMask(false);
            gl.bindVertexArray(vao);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.bindVertexArray(null);
            gl.depthMask(true);
            gl.enable(gl.DEPTH_TEST);
            gl.disable(gl.BLEND);
            gl.activeTexture(gl.TEXTURE0);
            return { shade, flare };
        },
        destroy() {
            clearProbe();
            if (atlas) gl.deleteTexture(atlas);
            if (scene) gl.deleteTexture(scene);
            gl.deleteVertexArray(vao);
            gl.deleteProgram(program);
        }
    };
}

const worldSunProjection = `
    uniform bool sunPass;
    uniform vec3 lightVector, lightRight, lightUp, lightOrigin;
    uniform vec2 lightExtent;
    vec3 sunCoordinates(vec3 position) {
        vec3 offset = position - lightOrigin;
        return vec3(dot(offset, lightRight) / lightExtent.x,
            dot(offset, lightUp) / lightExtent.x, -dot(offset, lightVector) / lightExtent.y);
    }`;

const worldSkySampling = `
    uniform sampler2D skyPanorama;
    uniform bool hasPanorama;
    uniform vec3 skyHorizon, skyZenith, skyProjection;
    uniform vec3 skyClock, skySun;
    vec3 sampleDaySky(vec3 ray) {
        float height = asin(clamp(ray.y, -1.0, 1.0));
        float bearing = atan(ray.x, ray.z);
        vec2 uv = vec2((bearing - skyProjection.x) / 6.2831853 + skyProjection.y,
            1.0 - clamp(height / skyProjection.z, 0.0, 1.0));
        vec3 backdrop = mix(vec3(0.62, 0.69, 0.77),
            mix(skyHorizon, skyZenith, smoothstep(0.1, 1.1, height)), smoothstep(0.0, 0.15, height));
        if (hasPanorama) {
            float visible = smoothstep(0.0, 0.14, height) * (1.0 - smoothstep(skyProjection.z * 0.82, skyProjection.z, height));
            backdrop = mix(backdrop, texture(skyPanorama, uv).rgb, visible);
        }
        vec3 night = mix(vec3(0.064, 0.082, 0.126), vec3(0.019, 0.033, 0.082), smoothstep(0.0, 0.85, height));
        vec3 tint = mix(vec3(1.0, 0.68, 0.49), vec3(1.0), skyClock.y);
        vec3 colour = mix(night, backdrop * tint, skyClock.x);
        float facingSun = max(0.0, dot(ray, skySun));
        float glow = (pow(facingSun, 85.0) * 0.27 + smoothstep(0.9992, 0.9997, facingSun) * 0.70) * skyClock.z;
        return mix(colour, vec3(1.0, 0.93, 0.78) * tint, min(1.0, glow));
    }`;
const worldSkyUniforms = ["skyPanorama", "hasPanorama", "skyHorizon", "skyZenith", "skyProjection", "skyClock", "skySun"];

const maxWorldPortals = 16;
const worldPortalClipping = `
    uniform vec4 portalRows[${maxWorldPortals * 4}];
    bool insidePortal(int index, vec3 position, float nearDepth, float farDepth) {
        int row = index * 4;
        vec4 point = vec4(position, 1.0);
        vec3 local = vec3(dot(portalRows[row], point), dot(portalRows[row + 1], point), dot(portalRows[row + 2], point));
        vec4 bounds = portalRows[row + 3];
        float across = abs(local.x) / bounds.x;
        float arch = sqrt(max(0.0, 1.0 - across * across));
        return local.z > nearDepth && local.z < farDepth && across < 1.0 && local.y > bounds.w &&
            local.y < bounds.y + (bounds.z - bounds.y) * arch;
    }`;

const maxPreviewLights = 12;
const worldSunLighting = `
    ${worldSunProjection}
    uniform bool useSunShadows;
    uniform sampler2D sunDepth;
    uniform vec3 sunIrradiance, airEye;
    uniform vec3 skyIrradiance[4], groundIrradiance[4];
    uniform vec4 fogEnd;
    uniform bool hasLightDistricts, useHaze;
    uniform sampler2D lightDistricts;
    uniform vec3 lightMap;
    uniform int localLightCount;
    uniform vec4 localLightPosition[${maxPreviewLights}];
    uniform vec4 localLightDirection[${maxPreviewLights}];
    uniform vec4 localLightColour[${maxPreviewLights}];
    uniform float hazeDaylight;
    const vec3 horizonHaze = vec3(0.62, 0.69, 0.77);
    float sunVisibility(vec3 position, vec3 normal) {
        if (!useSunShadows) return 1.0;
        float worldTexel = 2.0 * lightExtent.x / float(textureSize(sunDepth, 0).x);
        vec3 at = sunCoordinates(position + normal * worldTexel * 0.72) * 0.5 + 0.5;
        vec2 inset = vec2(1.5) / vec2(textureSize(sunDepth, 0));
        if (any(lessThan(at.xy, inset)) || any(greaterThan(at.xy, 1.0 - inset)) || at.z <= 0.0 || at.z >= 1.0)
            return 1.0;
        float occlusion = 0.0;
        vec2 stepSize = 1.0 / vec2(textureSize(sunDepth, 0));
        float bias = (0.04 + worldTexel * 0.08) / (2.0 * lightExtent.y);
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            float closest = texture(sunDepth, at.xy + vec2(x, y) * stepSize).r;
            occlusion += step(closest + bias, at.z);
        }
        return 1.0 - occlusion / 9.0;
    }
    vec3 localLightAt(vec3 position, vec3 normal) {
        vec3 irradiance = vec3(0.0);
        for (int i = 0; i < ${maxPreviewLights}; i++) {
            if (i >= localLightCount) break;
            vec3 delta = localLightPosition[i].xyz - position;
            float distanceSquared = dot(delta, delta);
            float range = localLightPosition[i].w;
            if (distanceSquared >= range * range) continue;
            vec3 towardLight = delta * inversesqrt(max(0.001, distanceSquared));
            float beam = dot(-towardLight, localLightDirection[i].xyz);
            float spread = smoothstep(localLightDirection[i].w, localLightColour[i].w, beam);
            float falloff = 1.0 - distanceSquared / (range * range);
            float facing = max(0.0, dot(towardLight, normal));
            irradiance += localLightColour[i].rgb * (spread * falloff * facing / (1.0 + 0.13 * distanceSquared));
        }
        return irradiance;
    }
    vec3 shadeDaylight(vec3 albedo, vec3 normal, vec3 world, vec3 shadowNormal, float sunHighlight, vec3 skyReflection) {
        if (sunPass) return vec3(1.0);
        float daylight = max(0.0, dot(normal, lightVector)) * sunVisibility(world, shadowNormal);
        vec3 linear = pow(max(albedo, vec3(0.0)), vec3(2.2));
        vec3 districts = hasLightDistricts ? texture(lightDistricts, (world.xz - lightMap.xy) / lightMap.z).rgb
            : vec3(1.0, 0.0, 0.0);
        vec4 weights = vec4(districts, max(0.0, 1.0 - dot(districts, vec3(1.0))));
        weights /= dot(weights, vec4(1.0));
        vec3 skyLight = skyIrradiance[0] * weights.x + skyIrradiance[1] * weights.y
            + skyIrradiance[2] * weights.z + skyIrradiance[3] * weights.w;
        vec3 groundLight = groundIrradiance[0] * weights.x + groundIrradiance[1] * weights.y
            + groundIrradiance[2] * weights.z + groundIrradiance[3] * weights.w;
        vec3 ambient = mix(groundLight, skyLight, 0.5 + normal.y * 0.5);
        vec3 radiance = linear * (ambient + localLightAt(world, normal)) + daylight * sunIrradiance * (linear + sunHighlight) + skyReflection;
        if (useHaze) {
            float end = dot(fogEnd, weights);
            float fog = smoothstep(end * 0.22, end, distance(airEye, world));
            radiance = mix(radiance, pow(horizonHaze, vec3(2.2)) * hazeDaylight, 0.37 * fog);
        }
        // Preserve bright snow and sun glints without clipping their colour
        // or changing the exposure when the camera crosses a district.
        radiance /= 1.0 + 0.22 * radiance;
        return pow(max(radiance, vec3(0.0)), vec3(1.0 / 2.2));
    }
    vec3 shadeDaylight(vec3 albedo, vec3 normal, vec3 world) {
        return shadeDaylight(albedo, normal, world, normal, 0.0, vec3(0.0));
    }`;

const worldSunUniforms = ["sunPass", "lightVector", "lightRight", "lightUp", "lightOrigin", "lightExtent", "useSunShadows",
    "sunDepth", "sunIrradiance", "skyIrradiance[0]", "groundIrradiance[0]", "airEye", "fogEnd", "useHaze",
    "lightDistricts", "hasLightDistricts", "lightMap", "hazeDaylight", "localLightCount",
    "localLightPosition[0]", "localLightDirection[0]", "localLightColour[0]"];

function createWorldDaylight(gl, source, compile, scheduleDraw, assets, authoredLights) {
    const rad = Math.PI / 180;
    // Scale the authored linear light colours to the preview's fixed exposure.
    // Frostbite's exposure feedback is outside this renderer.
    const light = (raw, fallback, level) => {
        if (!Array.isArray(raw) || raw.length !== 3 || !raw.every(x => Number.isFinite(x) && x >= 0)) return fallback;
        const luminance = raw[0] * 0.2126 + raw[1] * 0.7152 + raw[2] * 0.0722;
        return luminance > 0 ? raw.map(value => value * level / luminance) : raw;
    };
    const azimuth = (source?.sunAzimuth ?? -58) * rad;
    const elevation = (source?.sunElevation ?? 49) * rad;
    let direction, side, north;
    const sunLight = light(source?.sunColor, [1.54, 1.38, 1.17], 1.40).map(x => 1.40 + 0.65 * (x - 1.40));
    const regions = [source, ...[1, 2, 3].map(index => source?.regions?.[index] ?? source)];
    const skyLight = regions.flatMap(profile => light(profile?.skyLightColor, [0.26, 0.32, 0.37], 0.31)
        .map(x => 0.31 + 0.30 * (x - 0.31)));
    const groundLight = regions.flatMap(profile => light(profile?.groundLightColor, [0.13, 0.16, 0.20], 0.16)
        .map(x => 0.16 + 0.28 * (x - 0.16)));
    let lastTime, sunAmount, sceneSun, sceneSky, sceneGround, clock;
    function setTime(minutes) {
        if (minutes === lastTime) return;
        lastTime = minutes;
        const angle = (minutes - 720) * Math.PI / 720;
        const heading = azimuth + angle;
        const altitude = Math.asin(Math.sin(elevation) * Math.cos(angle));
        const sin = Math.sin(heading), cos = Math.cos(heading), up = Math.sin(altitude), level = Math.cos(altitude);
        direction = [sin * level, up, cos * level];
        side = [cos, 0, -sin];
        north = [-sin * up, level, -cos * up];
        const fade = (start, end) => {
            const t = Math.min(1, Math.max(0, (altitude - start * rad) / ((end - start) * rad)));
            return t * t * (3 - 2 * t);
        };
        const skyAmount = fade(-15, 14), neutral = fade(1, 32);
        sunAmount = fade(-1, 15);
        const dusk = [1, 0.66, 0.40];
        const night = [0.035, 0.055, 0.095];
        sceneSun = sunLight.map((value, i) => value * sunAmount * (dusk[i] + (1 - dusk[i]) * neutral));
        const bounce = (value, i) => value * (night[i % 3] + (1 - night[i % 3]) * skyAmount);
        sceneSky = skyLight.map(bounce);
        sceneGround = groundLight.map(bounce);
        clock = [skyAmount, neutral, sunAmount];
    }
    setTime(720);
    const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
    const lights = Array.isArray(authoredLights) ? authoredLights.slice(0, 10000).filter(lamp =>
        lamp && vector(lamp.position) && vector(lamp.direction) && Math.hypot(...lamp.direction) > 0.001 &&
        vector(lamp.colour) && lamp.colour.every(value => value >= 0 && value <= 16) &&
        Number.isFinite(lamp.radius) && lamp.radius > 0 && lamp.radius <= 512 &&
        Number.isFinite(lamp.intensity) && lamp.intensity > 0 && lamp.intensity <= 100000 &&
        (lamp.cone == null || (Array.isArray(lamp.cone) && lamp.cone.length === 2 && lamp.cone.every(Number.isFinite) &&
        lamp.cone[0] >= 0 && lamp.cone[0] < lamp.cone[1] && lamp.cone[1] <= 179))
    ) : [];
    const selectedPositions = new Float32Array(maxPreviewLights * 4);
    const selectedDirections = new Float32Array(maxPreviewLights * 4);
    const selectedColours = new Float32Array(maxPreviewLights * 4);
    let localCount = 0;
    function selectLocalLights(focus, view, extent) {
        localCount = 0;
        if (!view.eyeDistance || extent > 240 || !lights.length) return;
        const radius = Math.hypot(view.halfWidth, view.halfHeight);
        const nearby = [];
        for (const lamp of lights) {
            const [x, y, z] = lamp.position;
            const d = Math.hypot(x - focus[0], y - focus[1], z - focus[2]);
            if (d > radius + lamp.radius || (lamp.nightOnly && sunAmount >= 0.98)) continue;
            nearby.push({ lamp, d });
        }
        nearby.sort((a, b) => a.d - b.d);
        const count = Math.min(maxPreviewLights, nearby.length);
        for (let i = 0; i < count; i++) {
            const lamp = nearby[i].lamp, offset = i * 4;
            const strength = Math.min(12, lamp.intensity / 64) * (lamp.nightOnly ? 1 - sunAmount : 1);
            const length = Math.hypot(...lamp.direction);
            selectedPositions.set([...lamp.position, lamp.radius], offset);
            const outer = lamp.cone ? Math.cos(lamp.cone[1] * rad / 2) : -2;
            const inner = lamp.cone ? Math.cos(lamp.cone[0] * rad / 2) : -1;
            selectedDirections.set([...lamp.direction.map(value => value / length), outer], offset);
            selectedColours.set([...lamp.colour.map(value => value * strength), inner], offset);
        }
        localCount = count;
    }
    const fogEnd = regions.map(profile => Number.isFinite(profile?.fog?.end)
        ? Math.max(2200, Math.min(6400, profile.fog.end * 2.4)) : 4800);
    let shadow, sky, skyBytes = 0, origin = [0, 0, 0], extent = [300, 750], enabled = false, disposed = false;
    let panoramaRequested = false;
    const depthSize = 2048;
    const depthBytes = depthSize ** 2 * 2;
    const reservedBytes = depthBytes + 2048 * 512 * 4;
    const empty = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, empty);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([29, 72, 141, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    function loadPanorama() {
        if (panoramaRequested) return;
        panoramaRequested = true;
        const panorama = worldTextureUrl(source?.panorama, assets);
        if (!panorama) return;
        const image = new Image();
        image.onload = () => {
            if (disposed) return;
            const scale = Math.min(1, 2048 / image.width, 512 / image.height);
            const bitmap = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
            bitmap.getContext("2d").drawImage(image, 0, 0, bitmap.width, bitmap.height);
            sky = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, sky);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            skyBytes = bitmap.width * bitmap.height * 4;
            scheduleDraw();
        };
        image.src = panorama;
    }

    const skyVertex = `#version 300 es
        out vec2 screen;
        void main() {
            screen = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
            gl_Position = vec4(screen, 0.9999, 1.0);
        }`;
    const skyFragment = `#version 300 es
        precision highp float;
        in vec2 screen;
        uniform vec3 right, up, outward;
        uniform vec2 scale;
        ${worldSkySampling}
        out vec4 pixel;
        void main() {
            vec3 ray = normalize(-outward + screen.x * scale.x * right + screen.y * scale.y * up);
            pixel = vec4(sampleDaySky(ray), 1.0);
        }`;
    const skyProgram = compile(skyVertex, skyFragment);
    const skyVao = gl.createVertexArray();
    const skyUniforms = Object.fromEntries([...worldSkyUniforms, "right", "up", "outward", "scale"]
        .map(key => [key, gl.getUniformLocation(skyProgram, key)]));

    // The panorama is already display-encoded. Match that encoding when
    // blending it into the exported linear horizon and zenith colours.
    const skyColour = (raw, fallback) => raw?.map(channel => Math.max(0, channel) ** (1 / 2.2)) ?? fallback;
    const horizon = skyColour(source?.horizonColor, [0.34, 0.60, 0.88]);
    const zenith = skyColour(source?.zenithColor, [0.19, 0.40, 0.70]);
    function bindSky(uniforms) {
        gl.activeTexture(gl.TEXTURE6);
        gl.bindTexture(gl.TEXTURE_2D, sky ?? empty);
        gl.uniform1i(uniforms.skyPanorama, 6);
        gl.uniform1i(uniforms.hasPanorama, !!sky);
        gl.uniform3fv(uniforms.skyHorizon, horizon);
        gl.uniform3fv(uniforms.skyZenith, zenith);
        gl.uniform3fv(uniforms.skyClock, clock);
        gl.uniform3fv(uniforms.skySun, direction);
        gl.uniform3f(uniforms.skyProjection, azimuth, source?.panoramaSunU ?? 0.5, Math.max(1, source?.panoramaElevation ?? 45) * rad);
    }

    function drawSky(view, halfFov, enabled) {
        if (!enabled || !view.eyeDistance || !source) return;
        loadPanorama();
        gl.useProgram(skyProgram);
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        bindSky(skyUniforms);
        gl.uniform3fv(skyUniforms.right, view.right);
        gl.uniform3fv(skyUniforms.up, view.up);
        gl.uniform3fv(skyUniforms.outward, view.outward);
        gl.uniform2f(skyUniforms.scale, halfFov * view.aspect, halfFov);
        gl.bindVertexArray(skyVao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindVertexArray(null);
        gl.activeTexture(gl.TEXTURE0);
        gl.depthMask(true);
        gl.enable(gl.DEPTH_TEST);
    }

    function beginShadows(x, y, z, radius) {
        if (!shadow) {
            const texture = gl.createTexture();
            gl.activeTexture(gl.TEXTURE7);
            gl.bindTexture(gl.TEXTURE_2D, texture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, depthSize, depthSize);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            const target = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, target);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
            gl.drawBuffers([gl.NONE]);
            gl.readBuffer(gl.NONE);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.deleteFramebuffer(target);
                gl.deleteTexture(texture);
                gl.activeTexture(gl.TEXTURE0);
                return false;
            }
            shadow = { target, texture };
        }
        origin = [x, y, z];
        extent = [radius, Math.max(900, radius * 1.7)];
        enabled = false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.target);
        gl.viewport(0, 0, depthSize, depthSize);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.activeTexture(gl.TEXTURE0);
        return {
            view: {
                right: side, up: north, outward: direction, focusHeight: y,
                halfWidth: radius, halfHeight: radius, eyeDistance: 0, near: 0, aspect: 1
            },
            pixelSize: 2 * radius / depthSize
        };
    }

    return {
        get reserve() { return source ? reservedBytes : 4; },
        get bytes() { return skyBytes + (shadow ? depthBytes : 0) + 4; },
        drawSky,
        setTime,
        selectLocalLights,
        get activeLocalLights() { return localCount; },
        get sunAboveHorizon() { return direction[1] > 0.02; },
        get lensSun() { return direction[1] > 0.02 ? { direction, strength: sunAmount } : null; },
        beginShadows,
        finishShadows() {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            enabled = true;
        },
        withoutShadows() { enabled = false; },
        bind(u, casting, view, focus, map, districtTexture, daylight) {
            if (u.skyPanorama != null) bindSky(u);
            gl.uniform1i(u.sunPass, casting);
            gl.uniform1i(u.useSunShadows, enabled && !casting);
            gl.uniform3fv(u.lightVector, direction);
            gl.uniform3fv(u.lightRight, side);
            gl.uniform3fv(u.lightUp, north);
            gl.uniform3fv(u.lightOrigin, origin);
            gl.uniform2fv(u.lightExtent, extent);
            gl.uniform3fv(u.sunIrradiance, sceneSun);
            gl.uniform3fv(u["skyIrradiance[0]"], sceneSky);
            gl.uniform3fv(u["groundIrradiance[0]"], sceneGround);
            gl.uniform1f(u.hazeDaylight, 0.025 + 0.975 * clock[0]);
            gl.uniform1i(u.localLightCount, casting ? 0 : localCount);
            if (localCount && !casting) {
                gl.uniform4fv(u["localLightPosition[0]"], selectedPositions);
                gl.uniform4fv(u["localLightDirection[0]"], selectedDirections);
                gl.uniform4fv(u["localLightColour[0]"], selectedColours);
            }
            gl.uniform4fv(u.fogEnd, fogEnd);
            gl.uniform1i(u.useHaze, daylight && view.eyeDistance > 0);
            gl.uniform3f(u.lightMap, map.minX, map.minZ, map.size);
            gl.uniform1i(u.hasLightDistricts, !!districtTexture && !!source?.regions);
            gl.uniform1i(u.lightDistricts, 2);
            gl.activeTexture(gl.TEXTURE2);
            gl.bindTexture(gl.TEXTURE_2D, districtTexture ?? empty);
            gl.uniform3fv(u.airEye, focus.map((value, i) => value + view.outward[i] * view.eyeDistance));
            gl.uniform1i(u.sunDepth, 7);
            gl.activeTexture(gl.TEXTURE7);
            gl.bindTexture(gl.TEXTURE_2D, enabled && !casting ? shadow.texture : empty);
            gl.activeTexture(gl.TEXTURE0);
        },
        destroy() {
            disposed = true;
            if (shadow) {
                gl.deleteFramebuffer(shadow.target);
                gl.deleteTexture(shadow.texture);
            }
            if (sky) gl.deleteTexture(sky);
            gl.deleteTexture(empty);
            gl.deleteVertexArray(skyVao);
            gl.deleteProgram(skyProgram);
        }
    };
}
