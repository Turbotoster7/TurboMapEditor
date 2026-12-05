// SPDX-License-Identifier: GPL-3.0-only
"use strict";

function worldTextureUrl(value, assets) {
    if (typeof value !== "string") return null;
    if (value.startsWith("data:image/png;base64,")) return value;
    return assets && /^texture\/[a-f0-9]{32}\.png$/.test(value) ? assets.imageUrl(value) : null;
}


function createWorldSpray(gl, raw, compile, projection, projectionNames) {
    if (!Array.isArray(raw) || raw.length > 1024) throw new Error("Invalid spray catalogue.");
    const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
    const sources = raw.map(source => {
        const { position, right, forward, spread, interval, burst, lifetime, size, gravity, count, phase = 0 } = source;
        if (![position, right, forward, spread].every(vector) || ![interval, burst, lifetime, size, gravity, phase].every(Number.isFinite) ||
            interval <= 0 || interval > 180 || burst <= 0 || burst > interval || lifetime <= 0 || lifetime > 18 ||
            size <= 0 || size > 120 || gravity < 0 || gravity > 100 ||
            !Number.isInteger(count) || count < 1 || count > 48) throw new Error("Invalid spray emitter.");
        return { position, right, forward, spread, interval, burst, lifetime, size, gravity, count, phase };
    });
    const program = compile(
        `#version 300 es
        layout(location=0) in vec4 particle;
        layout(location=1) in float coverage;
        ${projection}
        out vec2 uv;
        out float opacity;
        flat out float seed;
        void main() {
            uv = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1)) * 2.0 - 1.0;
            opacity = coverage;
            seed = fract(dot(particle.xz, vec2(0.031, 0.047))) * 19.0;
            gl_Position = projectWorld(particle.xyz + (uv.x * right + uv.y * up) * particle.w);
        }`,
        `#version 300 es
        precision highp float;
        in vec2 uv;
        in float opacity;
        flat in float seed;
        out vec4 color;
        float grainAt(vec2 point) {
            vec3 hash = fract(vec3(point.xyx) * 0.1031);
            hash += dot(hash, hash.yzx + 33.33);
            return fract((hash.x + hash.y) * hash.z);
        }
        float noise(vec2 point) {
            vec2 cell = floor(point);
            vec2 t = fract(point);
            t = t * t * (3.0 - 2.0 * t);
            return mix(mix(grainAt(cell), grainAt(cell + vec2(1.0, 0.0)), t.x),
                mix(grainAt(cell + vec2(0.0, 1.0)), grainAt(cell + 1.0), t.x), t.y);
        }
        void main() {
            vec2 p = uv * vec2(1.08, 0.94);
            vec2 field = p * 3.8 + seed;
            vec2 warp = vec2(noise(field), noise(field.yx + 23.0)) - 0.5;
            vec2 cloud = p + warp * 0.6;
            float grain = 0.46 + 0.36 * noise(field * 2.6) + 0.18 * noise(field * 8.0);
            float coverage = opacity * grain * exp(-3.8 * dot(cloud, cloud)) *
                (1.0 - smoothstep(0.50, 1.0, length(p)));
            color = vec4(vec3(0.78, 0.87, 0.90) * coverage, coverage);
        }`);
    const uniforms = Object.fromEntries([...new Set([...projectionNames, ...worldSunUniforms])]
        .map(name => [name, gl.getUniformLocation(program, name)]));
    const capacity = 512;
    const buffer = gl.createBuffer(), vao = gl.createVertexArray();
    const data = new Float32Array(capacity * 5);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    const random = seed => {
        const a = Math.sin(seed * 19.121 + 13.17) * 43758.5453;
        return a - Math.floor(a);
    };
    return {
        get bytes() { return data.byteLength; },
        nearby(camera) {
            return sources.some(({position}) => Math.hypot(position[0] - camera.x, position[2] - camera.z) < 1200 + camera.extent);
        },
        draw(view, camera, seconds, useProjection) {
            const eye = [camera.x + view.outward[0] * view.eyeDistance,
                view.focusHeight + view.outward[1] * view.eyeDistance, camera.z + view.outward[2] * view.eyeDistance];
            const particles = [];
            for (const emitter of sources) {
                const { position, right, forward, spread, interval, burst, lifetime, size, gravity, count, phase } = emitter;
                const range = Math.hypot(...position.map((value, axis) => value - eye[axis]));
                if (range > 1200) continue;
                const time = ((seconds + phase) % interval + interval) % interval;
                for (let i = 0; i < count; i++) {
                    const seed = position[0] + position[2] * 0.14 + 17 * i;
                    const age = time - burst * i / count;
                    const life = lifetime * (0.65 + random(seed) * 0.35);
                    if (age < 0 || age >= life) continue;
                    const across = (random(seed + 1) - 0.5) * spread[0];
                    const along = (random(seed + 2) - 0.5) * spread[2];
                    const rise = gravity * age * (life - age) * 0.40 + spread[1] * random(seed + 3);
                    const centre = [position[0] + right[0] * across + forward[0] * along, position[1] + rise,
                        position[2] + right[2] * across + forward[2] * along];
                    const delta = centre.map((value, axis) => value - eye[axis]);
                    const dot = axis => delta[0] * axis[0] + delta[1] * axis[1] + delta[2] * axis[2];
                    const depth = -dot(view.outward);
                    const progress = age / life;
                    const radius = size * (0.24 + 0.40 * progress);
                    if (depth <= view.near || Math.abs(dot(view.right)) > depth * view.halfWidth / view.eyeDistance + radius ||
                        Math.abs(dot(view.up)) > depth * view.halfHeight / view.eyeDistance + radius) continue;
                    const coverage = Math.min(1, progress * 5) * (1 - progress) ** 1.4 * Math.max(0, 1 - range / 1200);
                    particles.push({ depth, centre, radius, coverage });
                }
            }
            particles.sort((a, b) => b.depth - a.depth);
            const visible = particles.slice(-capacity);
            if (!visible.length) return 0;
            visible.forEach(({centre, radius, coverage}, i) => data.set([...centre, radius, coverage], i * 5));
            gl.useProgram(program);
            useProjection(uniforms, view);
            gl.bindVertexArray(vao);
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, data.subarray(0, visible.length * 5));
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.depthMask(false);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, visible.length);
            gl.depthMask(true);
            gl.disable(gl.BLEND);
            gl.bindVertexArray(null);
            return visible.length;
        },
        destroy() {
            gl.deleteVertexArray(vao);
            gl.deleteBuffer(buffer);
            gl.deleteProgram(program);
        }
    };
}

function worldMotionTracks(raw, models) {
    if (!Array.isArray(raw) || raw.length > 512) throw new Error("Invalid scenery motion catalogue.");
    let total = 0;
    return raw.map(({ model, keys, phase = 0, scale = 1 }) => {
        if (!Number.isSafeInteger(model) || !models[model]?.lods?.length ||
            !Array.isArray(keys) || keys.length < 2 || keys.length > 4096 ||
            !Number.isFinite(phase) || !Number.isFinite(scale) || scale <= 0 || scale > 32 ||
            (total += keys.length) > 65536) throw new Error("Invalid scenery motion track.");
        let previous = -1;
        const poses = keys.map(key => {
            if (!Array.isArray(key) || key.length !== 8 || !key.every(Number.isFinite) ||
                key[0] <= previous || key[0] > 3600) throw new Error("Invalid motion keyframe.");
            const length = Math.hypot(...key.slice(4));
            if (!Number.isFinite(length) || length < 0.001) throw new Error("Invalid motion orientation.");
            previous = key[0];
            return [...key.slice(0, 4), ...key.slice(4).map(n => n / length)];
        });
        if (poses[0][0] !== 0) throw new Error("A motion track must start at zero.");
        return { model, poses, scale, phase, duration: previous };
    });
}

function sampleWorldMotion({ model, poses, scale, phase, duration }, seconds) {
    const time = ((seconds + phase) % duration + duration) % duration;
    let low = 0, high = poses.length - 1;
    while (high - low > 1) {
        const middle = (low + high) >> 1;
        if (poses[middle][0] <= time) low = middle;
        else high = middle;
    }
    const before = poses[low], after = poses[high];
    const weight = (time - before[0]) / (after[0] - before[0]);
    const mix = (i, sign = 1) => before[i] * (1 - weight) + after[i] * weight * sign;
    const dot = before[4] * after[4] + before[5] * after[5] + before[6] * after[6] + before[7] * after[7];
    const sign = dot < 0 ? -1 : 1;
    const lengths = [mix(4, sign), mix(5, sign), mix(6, sign), mix(7, sign)];
    const length = Math.hypot(...lengths);
    const [x, y, z, w] = lengths.map(n => n / length);
    const basis = [
        1 - 2 * (y*y + z*z), 2 * (x*y + z*w), 2 * (x*z - y*w),
        2 * (x*y - z*w), 1 - 2 * (x*x + z*z), 2 * (y*z + x*w),
        2 * (x*z + y*w), 2 * (y*z - x*w), 1 - 2 * (x*x + y*y)
    ];
    return [model, ...basis.map(n => n * scale), mix(1), mix(2), mix(3)];
}

function createWorldScenery(gl, source, compile, project, projectionNames, requestFrame, portals, assets) {
    const multisample = gl.getContextAttributes().antialias;
    const filtering = gl.getExtension("EXT_texture_filter_anisotropic");
    const maxAnisotropy = filtering ? Math.min(16, gl.getParameter(filtering.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1;
    const palettes = {
        Buildings: [0.64, 0.56, 0.45], Foliage: [0.33, 0.43, 0.24], Rocks: [0.58, 0.46, 0.33],
        Structures: [0.52, 0.49, 0.42], Water: [0.19, 0.41, 0.48], Roads: [0.32, 0.31, 0.30],
        Paths: [0.60, 0.48, 0.34], Lots: [0.42, 0.41, 0.39], Vehicles: [0.43, 0.47, 0.51]
    };
    const vertex = `#version 300 es
        layout(location=0) in vec3 position;
        layout(location=1) in vec2 texcoord;
        layout(location=2) in vec3 axisX;
        layout(location=3) in vec3 axisY;
        layout(location=4) in vec3 axisZ;
        layout(location=5) in vec3 translation;
        layout(location=6) in vec2 markingCoord;
        layout(location=7) in vec3 meshNormal;
        ${project}
        uniform float decalExtent;
        uniform float windTime;
        out vec3 world;
        out vec2 uv;
        out vec2 lineUv;
        out vec3 worldNormal;
        void main() {
            mat3 basis = mat3(axisX, axisY, axisZ);
            world = basis * position + translation;
            if (windTime > 0.0) {
                float phase = windTime * 1.6 + dot(translation.xz, vec2(0.035, 0.027));
                float bend = clamp((world.y - translation.y) * 0.045, 0.0, 0.8);
                world.xz += vec2(sin(phase), cos(phase * 0.75)) * bend * bend;
            }
            worldNormal = transpose(inverse(basis)) * meshNormal;
            uv = texcoord;
            lineUv = markingCoord;
            gl_Position = decalExtent > 0.0
                ? vec4((world.xz - focus.xz) / decalExtent, 0.0, 1.0)
                : projectWorld(world);
        }`;
    const fragment = `#version 300 es
        precision highp float;
        uniform sampler2D albedo, detailMap, lineMap, opacityMap, smoothnessMap, normalMap, waterNoise;
        uniform vec3 baseColour, focus, right, up, outward, materialTint;
        uniform float decalExtent, eyeDistance;
        uniform bool hasTexture, hasDetail, hasLine, hasOpacity, opacityAlpha, hasSmoothness, hasNormal;
        uniform float opacityFactor;
        uniform vec2 detailScale;
        uniform bool transformLineUv;
        uniform vec4 lineTransform;
        uniform bool cutout, smoothCutout, blended, groundSurface, waterSurface, hasWaterNoise;
        uniform sampler2D shoreReflection;
        uniform float waterTime;
        uniform vec2 reflectionViewport;
        uniform float reflectionHeight;
        uniform bool hasShoreReflection, reflectionPass, selected;
        uniform int cutPortal;
        uniform float cutPortalFar;
        ${worldSunLighting}
        ${worldSkySampling}
        ${worldPortalClipping}
        in vec3 world;
        in vec2 uv;
        in vec2 lineUv;
        in vec3 worldNormal;
        out vec4 outputColour;
        vec2 rippleSlope(vec2 point) {
            float centre = texture(waterNoise, point).r;
            return vec2(texture(waterNoise, point + vec2(0.007, 0.0)).r,
                texture(waterNoise, point + vec2(0.0, 0.007)).r) - centre;
        }
        void main() {
            if (reflectionPass && world.y < reflectionHeight) discard;
            if (cutPortal >= 0 && insidePortal(cutPortal, world, -1.0, cutPortalFar)) discard;
            vec4 surface = hasTexture ? texture(albedo, uv) : vec4(baseColour, 1.0);
            vec4 mask = hasOpacity ? texture(opacityMap, uv) : vec4(1.0);
            float maskCoverage = opacityAlpha ? mask.a : mask.r;
            if (decalExtent > 0.0) {
                float coverage = hasOpacity ? maskCoverage : surface.a;
                outputColour = vec4(surface.rgb * materialTint, coverage * opacityFactor);
                return;
            }
            vec3 dx = dFdx(world), dy = dFdy(world);
            vec3 geometric = normalize(cross(dx, dy));
            if (!gl_FrontFacing) geometric = -geometric;
            if (groundSurface && geometric.y < 0.0) geometric = -geometric;
            vec3 normal = geometric;
            vec4 normalTexel = hasNormal ? texture(normalMap, uv) : vec4(0.5);
            if (dot(worldNormal, worldNormal) > 1e-8) {
                normal = normalize(worldNormal);
                if (dot(normal, geometric) < 0.0) normal = -normal;
            }
            if (hasNormal) {
                vec2 du = dFdx(uv), dv = dFdy(uv);
                float determinant = du.x * dv.y - du.y * dv.x;
                if (abs(determinant) > 1e-10) {
                    vec3 along = (dx * dv.y - dy * du.y) / determinant;
                    vec3 across = (dy * du.x - dx * dv.x) / determinant;
                    vec3 tangent = normalize(along - dot(along, normal) * normal);
                    vec3 bitangent = cross(normal, tangent);
                    if (dot(bitangent, across) < 0.0) bitangent = -bitangent;
                    vec2 xy = normalTexel.rg * 2.0 - 1.0;
                    float up = sqrt(max(0.0, 1.0 - dot(xy, xy)));
                    normal = normalize(mat3(tangent, bitangent, normal) * vec3(xy, up));
                }
            }
            if (hasDetail) surface.rgb *= mix(vec3(1.0), texture(detailMap, uv * detailScale).rgb * 2.0, 0.24);
            if (hasLine) {
                vec2 paintUv = transformLineUv ? (uv + lineTransform.zw) * lineTransform.xy : lineUv;
                vec4 line = texture(lineMap, paintUv);
                if (transformLineUv) {
                    line.a *= smoothstep(0.0, 0.006, paintUv.x) * (1.0 - smoothstep(0.994, 1.0, paintUv.x));
                }
                surface.rgb = mix(surface.rgb, line.rgb, line.a);
            }
            surface.rgb *= materialTint;
            float opacity = (hasOpacity ? maskCoverage : (cutout || blended ? surface.a : 1.0)) * opacityFactor;
            if (opacity < (blended ? 0.004 : smoothCutout ? 0.06 : 0.42)) discard;
            vec3 toEye = eyeDistance == 0.0 ? outward : normalize(focus + outward * eyeDistance - world);
            if (waterSurface) {
                vec2 wave = world.xz;
                vec2 surfaceSlope = 0.017 * vec2(0.90, 0.43) * cos(dot(wave, vec2(0.19, 0.09)) - waterTime * 1.15)
                    + 0.012 * vec2(-0.31, 0.95) * cos(dot(wave, vec2(-0.12, 0.37)) - waterTime * 1.82);
                if (hasWaterNoise) {
                    surfaceSlope += 0.15 * rippleSlope(wave / 20.0 + waterTime * vec2(-0.043, 0.021))
                        + 0.073 * rippleSlope(vec2(wave.y, -wave.x) / 6.5 + waterTime * vec2(0.031, -0.057));
                }
                float pixelMetres = max(length(dFdx(wave)), length(dFdy(wave)));
                surfaceSlope *= 1.0 - smoothstep(0.7, 14.0, pixelMetres);
                vec3 ripple = normalize(vec3(surfaceSlope.x, 1.0, surfaceSlope.y));
                vec3 reflected = reflect(-toEye, ripple);
                float fresnel = 0.02 + 0.98 * pow(1.0 - clamp(dot(toEye, ripple), 0.0, 1.0), 5.0);
                vec3 environment = sampleDaySky(reflected);
                if (hasShoreReflection && abs(world.y - reflectionHeight) < 1.0) {
                    vec2 imageUv = gl_FragCoord.xy / reflectionViewport;
                    imageUv += vec2(dot(ripple, right), dot(ripple, up) - up.y) * 0.23;
                    vec2 edge = min(imageUv, 1.0 - imageUv);
                    float blend = smoothstep(0.0, 0.022, min(edge.x, edge.y));
                    // The mirror target carries premultiplied coverage against a transparent background.
                    vec4 shore = texture(shoreReflection, imageUv);
                    environment = environment * (1.0 - shore.a * blend) + shore.rgb * blend;
                }
                float sunAngle = max(0.0, dot(reflected, lightVector));
                float glint = (pow(sunAngle, 164.0) * 0.75 + pow(sunAngle, 46.0) * 0.25) *
                    sunVisibility(world, vec3(0.0, 1.0, 0.0));
                vec3 water = shadeDaylight(vec3(0.07, 0.26, 0.30), ripple, world);
                vec3 linearWater = mix(pow(water, vec3(2.2)), pow(environment, vec3(2.2)), fresnel);
                linearWater += sunIrradiance * (glint * 1.18);
                water = pow(linearWater / (1.0 + 0.22 * linearWater), vec3(1.0 / 2.2));
                outputColour = vec4(water, 1.0);
                return;
            }
            float highlight = 0.0;
            vec3 skyReflection = vec3(0.0);
            if (hasSmoothness && !sunPass) {
                float smoothness = texture(smoothnessMap, uv).r;
                vec3 halfVector = normalize(lightVector + toEye);
                float response = pow(max(0.0, dot(normal, halfVector)), mix(8.0, 135.0, smoothness));
                float specular = mix(0.3, 1.0, normalTexel.a);
                highlight = response * smoothness * specular * 0.52;
                float grazing = pow(1.0 - clamp(dot(normal, toEye), 0.0, 1.0), 5.0);
                vec3 reflected = sampleDaySky(reflect(-toEye, normal));
                skyReflection = pow(reflected, vec3(2.2)) * mix(0.045, 0.35, grazing) * smoothness * specular;
            }
            vec3 colour = shadeDaylight(surface.rgb, normal, world, geometric, highlight, skyReflection);
            if (selected) colour = mix(colour, vec3(0.16, 0.81, 0.89), 0.48);
            float coverage = blended ? opacity : smoothCutout ? smoothstep(0.06, 0.86, opacity) : 1.0;
            outputColour = vec4(colour, coverage);
        }`;
    if (!source || !Array.isArray(source.models) || !Array.isArray(source.tiles) || !source.textures) {
        throw new Error("Invalid world scenery catalogue.");
    }
    const placementName = name => name.toLowerCase().replace(/_mesh$/, "");
    let placementModels;

    function namedPlacements(placements) {
        if (!placementModels) {
            placementModels = new Map();
            source.models.forEach(({ name }, index) => {
                const key = placementName(name);
                // Two models claiming the same source name are ambiguous.
                placementModels.set(key, placementModels.has(key) ? null : index);
            });
        }
        return placements.map(row => {
            if (!row) return null;
            const [name, ...matrix] = row;
            const index = placementModels.get(placementName(name));
            return index == null ? null : [index, ...matrix];
        });
    }
    function placedRadius(model, matrix, offset) {
        // The largest row sum of the basis Gram matrix bounds the transformed
        // sphere, including non-uniform scale and shear in composed placements.
        const dot = (a, b) => matrix[a] * matrix[b] + matrix[a + 1] * matrix[b + 1] + matrix[a + 2] * matrix[b + 2];
        const x = offset, y = offset + 3, z = offset + 6;
        const xy = Math.abs(dot(x, y)), xz = Math.abs(dot(x, z)), yz = Math.abs(dot(y, z));
        return model.radius * Math.sqrt(Math.max(dot(x, x) + xy + xz, dot(y, y) + xy + yz, dot(z, z) + xz + yz));
    }
    const tracks = worldMotionTracks(source.motion ?? [], source.models);
    const batchesByTile = source.tiles.map(([x, z, rows]) => {
        let hasWater = false;
        let reach = 0;
        const radii = new Float64Array(rows.length);
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const model = source.models[row[0]];
            if (!model || row.length !== 13) continue;
            const radius = placedRadius(model, row, 1);
            if (model.group === "Water") hasWater = true;
            radii[i] = radius;
            const distance = Math.hypot(row[10] - x - 256, row[12] - z - 256);
            if (Number.isFinite(radius + distance)) reach = Math.max(reach, distance + radius);
        }
        return [x, z, rows, hasWater, reach, radii];
    });
    const program = compile(vertex, fragment);
    const uniforms = Object.fromEntries([...projectionNames, ...worldSunUniforms, ...worldSkyUniforms,
        "albedo", "baseColour", "materialTint", "detailMap", "detailScale", "hasDetail", "lineMap", "opacityMap", "smoothnessMap", "normalMap", "hasTexture", "hasLine",
        "transformLineUv", "lineTransform",
        "hasOpacity", "opacityAlpha", "opacityFactor", "hasSmoothness", "hasNormal", "cutout", "smoothCutout", "blended", "groundSurface", "waterSurface", "decalExtent",
        "waterNoise", "hasWaterNoise", "shoreReflection", "reflectionViewport", "hasShoreReflection", "waterTime",
        "cutPortal", "cutPortalFar", "portalRows[0]", "windTime", "selected"]
        .map(name => [name, gl.getUniformLocation(program, name)]));
    const vao = gl.createVertexArray();
    const instances = gl.createBuffer();
    const maxInstances = 8000;
    const instanceBytes = maxInstances * 48;
    gl.bindBuffer(gl.ARRAY_BUFFER, instances);
    gl.bufferData(gl.ARRAY_BUFFER, instanceBytes, gl.DYNAMIC_DRAW);

    const cache = new Map();
    let memory = 0;
    let limit = 0;
    let textureLimit = 512;
    const roadTextures = new Set();
    for (const model of source.models) if (model.group === "Roads") {
        for (const { parts } of model.lods) for (const part of parts) {
            for (const key of ["texture", "detail", "normal", "smoothness", "line", "opacity"]) {
                if (part[key]) roadTextures.add(part[key]);
            }
        }
    }
    const gpuTextureLimit = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    function textureMax(id) {
        // Pavement colour and fine grain both need their source mip up close.
        // Allocate them through the same bounded cache as the other materials.
        if (!roadTextures.has(id) || limit < 128 * 1024 ** 2) return textureLimit;
        return Math.min(gpuTextureLimit, limit >= 384 * 1024 ** 2 ? 4096 : 2048);
    }
    let alive = true;
    let frame = 0;
    let allowance = 0;
    let loading = 0;
    const textureRequests = new Set();
    const badTextures = new Set();
    const meshRequests = new Set();
    const receivedMeshes = new Map();
    const transport = assets && new AbortController();
    const receiveLimit = 32 * 1024 ** 2;
    let receivedBytes = 0, loadingBytes = 0, missingMeshes = 0;
    let workPending = false;
    const uploadPerFrame = 7 * 1024 ** 2;
    const binary = (str) => {
        const raw = atob(str);
        const bytes = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
        return bytes;
    };

    // Water comes from the catalogue's own placed meshes. The plane is in
    // world metres, not the local origin of the mesh or a guessed sea level.
    const waterBounds = [];
    for (const [, , rows, hasWater] of batchesByTile) {
        if (!hasWater) continue;
        for (const [id, ...matrix] of rows) {
            const model = source.models[id];
            if (model?.group !== "Water" || matrix.length !== 12) continue;
            const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
            const triangles = [];
            for (const part of model.lods[0]?.parts ?? []) {
                if (!part.vertexData || !part.indexData || ![2, 4].includes(part.indexBytes)) continue;
                const stride = (part.line ? 28 : 20) + (part.vertexNormals ? 8 : 0);
                const bytes = binary(part.vertexData);
                const indexBytes = binary(part.indexData);
                if (bytes.byteLength !== part.vertices * stride || indexBytes.byteLength !== part.indices * part.indexBytes) continue;
                const vertices = new DataView(bytes.buffer);
                const indices = new DataView(indexBytes.buffer);
                const points = [];
                for (let offset = 0; offset < bytes.byteLength; offset += stride) {
                    const x = vertices.getFloat32(offset, true), y = vertices.getFloat32(offset + 4, true);
                    const z = vertices.getFloat32(offset + 8, true);
                    const point = min.map((_, axis) => matrix[axis] * x + matrix[axis + 3] * y +
                        matrix[axis + 6] * z + matrix[axis + 9]);
                    point.forEach((value, axis) => {
                        min[axis] = Math.min(min[axis], value);
                        max[axis] = Math.max(max[axis], value);
                    });
                    points.push(point);
                }
                const pointAt = part.indexBytes === 2 ? i => points[indices.getUint16(i * 2, true)] :
                    i => points[indices.getUint32(i * 4, true)];
                for (let i = 0; i + 2 < part.indices; i += 3) {
                    const a = pointAt(i), b = pointAt(i + 1), c = pointAt(i + 2);
                    if (!a || !b || !c) continue;
                    const ux = b[0] - a[0], uz = b[2] - a[2], vx = c[0] - a[0], vz = c[2] - a[2];
                    const area = ux * vz - uz * vx;
                    if (Math.abs(area) > 1e-4) triangles.push({ x: a[0], z: a[2], ux, uz, vx, vz, area });
                }
            }
            if (min.every(Number.isFinite) && max[1] - min[1] <= 1) waterBounds.push({ min, max, triangles });
        }
    }

    function coversGround(x, y, z) {
        for (const { min, max, triangles } of waterBounds) {
            if (y > min[1] || x < min[0] || x > max[0] || z < min[2] || z > max[2]) continue;
            for (const triangle of triangles) {
                const dx = x - triangle.x, dz = z - triangle.z;
                const u = (dx * triangle.vz - dz * triangle.vx) / triangle.area;
                const v = (triangle.ux * dz - triangle.uz * dx) / triangle.area;
                if (u >= 0 && v >= 0 && u + v <= 1) return true;
            }
        }
        return false;
    }

    function reflectionHeight(camera, view) {
        const eyeHeight = view.focusHeight + view.outward[1] * view.eyeDistance;
        const radius = Math.max(view.halfWidth, view.halfHeight) * 2.4;
        let elevation, closest = Infinity;
        for (const { min, max } of waterBounds) {
            if (eyeHeight <= max[1]) continue;
            const dx = Math.max(min[0] - camera.x, camera.x - max[0], 0);
            const dz = Math.max(min[2] - camera.z, camera.z - max[2], 0);
            const distance = Math.hypot(dx, dz, view.focusHeight - min[1]);
            if (distance < Math.min(radius, closest)) {
                closest = distance;
                elevation = min[1];
            }
        }
        return elevation;
    }

    function trim(target) {
        while (memory > target && cache.size) {
            const entry = Array.from(cache.entries()).find(([, value]) => value.lastFrame !== frame);
            if (!entry) break;
            const [key, value] = entry;
            value.free();
            memory -= value.bytes;
            cache.delete(key);
        }
        return memory <= target;
    }

    function remember(key, bytes, make) {
        const current = cache.get(key);
        if (current) {
            cache.delete(key);
            cache.set(key, current);
            current.lastFrame = frame;
            return current;
        }
        if (bytes > limit) return null;
        if (bytes > allowance && allowance !== uploadPerFrame) {
            workPending = true;
            return null;
        }
        if (!trim(limit - bytes)) return null;
        const value = make();
        if (!value) return null;
        cache.set(key, { ...value, bytes, lastFrame: frame });
        memory += bytes;
        allowance -= bytes;
        return value;
    }

    function loadMesh(part, pavement) {
        if (part.unreadable) return null;
        const normalOffset = part.line ? 28 : 20;
        const stride = normalOffset + (part.vertexNormals ? 8 : 0);
        const vertexBytes = part.vertices * stride;
        const bytes = vertexBytes + part.indices * part.indexBytes;
        const current = cache.get(part);
        if (current) return remember(part, bytes, () => null);
        const packet = receivedMeshes.get(part);
        if (part.meshFile && !packet) {
            if (assets && /^mesh\/[a-f0-9]{32}\.bin$/.test(part.meshFile) && bytes <= limit &&
                !meshRequests.has(part) && meshRequests.size < (pavement ? 10 : 7) && bytes + loadingBytes <= receiveLimit) {
                while (bytes + loadingBytes + receivedBytes > receiveLimit) {
                    const [oldest, payload] = receivedMeshes.entries().next().value;
                    receivedMeshes.delete(oldest);
                    receivedBytes -= payload.byteLength;
                }
                meshRequests.add(part);
                loadingBytes += bytes;
                assets.read(part.meshFile, { signal: transport.signal })
                    .then(response => {
                        if (!response.ok) throw new Error(`Could not load scenery (${response.status}).`);
                        return response.arrayBuffer();
                    })
                    .then(data => {
                        if (data.byteLength !== bytes) throw new Error("Incomplete scenery mesh.");
                        if (!alive) return;
                        receivedMeshes.set(part, new Uint8Array(data));
                        receivedBytes += bytes;
                    })
                    .catch(() => { if (alive) { part.unreadable = true; missingMeshes++; } })
                    .finally(() => {
                        meshRequests.delete(part);
                        loadingBytes -= bytes;
                        if (alive) requestFrame();
                    });
            }
            return null;
        }
        return remember(part, bytes, () => {
            const vertices = packet ? packet.subarray(0, vertexBytes) : binary(part.vertexData);
            const indices = packet ? packet.subarray(vertexBytes) : binary(part.indexData);
            if (packet) {
                receivedMeshes.delete(part);
                receivedBytes -= packet.byteLength;
            }
            if (vertices.byteLength !== part.vertices * stride || indices.byteLength !== part.indices * part.indexBytes) {
                part.unreadable = true;
                return null;
            }
            const vbo = gl.createBuffer(), ibo = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
            gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
            return { vbo, ibo, stride, normalOffset, free() { gl.deleteBuffer(vbo); gl.deleteBuffer(ibo); } };
        });
    }

    function bindTexture(id) {
        if (!id || badTextures.has(id)) return false;
        const current = cache.get(id);
        if (current) {
            gl.bindTexture(gl.TEXTURE_2D, remember(id, 0, () => null).texture);
            return true;
        }
        const url = worldTextureUrl(source.textures[id], assets);
        if (textureRequests.has(id) || !url) return false;
        if (loading >= (roadTextures.has(id) ? 8 : 5)) return false;
        textureRequests.add(id);
        loading++;
        const image = new Image();
        image.onload = () => {
            textureRequests.delete(id);
            loading--;
            if (!alive) return;
            const originalSize = Math.max(image.width, image.height);
            if (originalSize > gpuTextureLimit) {
                badTextures.add(id);
                return;
            }
            const scale = Math.min(1, textureMax(id) / originalSize);
            const width = Math.max(1, Math.round(image.width * scale));
            const height = Math.max(1, Math.round(image.height * scale));
            const bytes = Math.ceil(width * height * 4 * 4 / 3);
            const available = allowance;
            allowance = Math.max(bytes, allowance);
            const result = remember(id, bytes, () => {
                const texture = gl.createTexture();
                gl.activeTexture(gl.TEXTURE0 + 5);
                gl.bindTexture(gl.TEXTURE_2D, texture);
                let pixels = image;
                if (scale < 1) {
                    pixels = new OffscreenCanvas(width, height);
                    const context = pixels.getContext("2d");
                    context.imageSmoothingQuality = "high";
                    context.drawImage(image, 0, 0, width, height);
                }
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                if (filtering) gl.texParameterf(gl.TEXTURE_2D, filtering.TEXTURE_MAX_ANISOTROPY_EXT, maxAnisotropy);
                gl.generateMipmap(gl.TEXTURE_2D);
                gl.activeTexture(gl.TEXTURE0);
                return { texture, originalSize, size: Math.max(width, height), free() { gl.deleteTexture(texture); } };
            });
            allowance = available;
            // A full frame can pin all visible resources. Retry only after the
            // camera moves or a budget change if this texture could not fit.
            if (result) requestFrame();
        };
        image.onerror = () => {
            textureRequests.delete(id);
            badTextures.add(id);
            loading--;
            if (alive) requestFrame();
        };
        image.src = url;
        return false;
    }

    function draw(view, camera, pixelSize, quality, enabled, useProjection, {
        cover = [], casting = false, decalExtent = 0, reflection, wind = 0, waterTime = 0, selection
    } = {}) {
        frame++;
        allowance = uploadPerFrame;
        workPending = false;
        const nearRange = decalExtent ? decalExtent * Math.SQRT2 : Math.min(4700, (camera.extent * 2.7 + 320) * quality);
        const overview = camera.top && camera.extent > 2300 * quality;
        if (overview && !enabled.has("Water")) return { count: 0, levels: [], triangles: 0 };
        const eye = [camera.x + view.outward[0] * view.eyeDistance,
            view.focusHeight + view.outward[1] * view.eyeDistance, camera.z + view.outward[2] * view.eyeDistance];
        const candidates = [];
        const within = (x, z, radius) => Math.hypot(x - camera.x, z - camera.z) <= nearRange + radius;
        const activeTiles = cover.length ? [...batchesByTile, [camera.x - 256, camera.z - 256, cover, false, Infinity]] : batchesByTile;
        for (const [x, z, rows, hasWater, reach, radii] of activeTiles) {
            if (!hasWater && (overview || !within(x + 256, z + 256, reach))) continue;
            for (let i = 0; i < rows.length; i++) {
                const [modelIndex, ...matrix] = rows[i];
                const model = source.models[modelIndex];
                if (!model || !enabled.has(model.group) || !Object.hasOwn(palettes, model.group) || matrix.length !== 12) continue;
                const water = model.group === "Water";
                if (overview && !water) continue;
                const [x, y, z] = matrix.slice(9);
                const radius = radii ? radii[i] : placedRadius(model, matrix, 0);
                if (!Number.isFinite(radius)) continue;
                if (!water && !within(x, z, radius)) continue;
                const delta = [x - eye[0], y - eye[1], z - eye[2]];
                const dot = (axis) => delta[0] * axis[0] + delta[1] * axis[1] + delta[2] * axis[2];
                const depth = view.eyeDistance ? -dot(view.outward) : view.eyeDistance;
                if (view.eyeDistance && depth < -radius) continue;
                const scale = view.eyeDistance ? (Math.max(0, depth) + radius) / view.eyeDistance : 1;
                if (Math.abs(dot(view.right)) > view.halfWidth * scale + radius ||
                    Math.abs(dot(view.up)) > view.halfHeight * scale + radius) continue;
                const projected = radius / (Math.max(0.08, scale) * pixelSize);
                if (projected < (model.group === "Foliage" ? 1.8 : 1.0) / quality) continue;
                const distance = Math.hypot(...delta);
                const detail = projected * quality;
                const lod = detail > 58 && distance < 670 * quality ? 0 :
                    detail > 24 && distance < 1350 * quality ? Math.min(1, model.lods.length - 1) :
                    detail > 11 && distance < 2200 * quality ? Math.min(2, model.lods.length - 1) :
                        model.lods.length - 1;
                candidates.push({ modelIndex, model, matrix, lod, distance, selected: selection?.has(rows[i]) });
            }
        }
        // Pavement and its matching terrain should arrive before small props.
        candidates.sort((a, b) => Number(b.model.group === "Roads") - Number(a.model.group === "Roads") || a.distance - b.distance);
        const batches = new Map();
        const combined = new Float32Array(Math.min(maxInstances, candidates.length) * 12);
        const triangleLimit = Math.min(1700000, Math.floor(limit / 38));
        let count = 0, triangles = 0;
        for (const item of candidates) {
            if (count === maxInstances) break;
            let lod = item.lod;
            while (lod < item.model.lods.length - 1 && triangles + item.model.lods[lod].triangles > triangleLimit) lod++;
            const level = item.model.lods[lod];
            if (triangles + level.triangles > triangleLimit) continue;
            const key = `${item.modelIndex}/${lod}${item.selected ? "/selected" : ""}`;
            const portal = item.model.cutPortal;
            const cutPortal = Number.isSafeInteger(portal) && portal >= 0 && portal < portals.length / 16 ? portal : -1;
            const far = item.model.cutPortalFar;
            const cutPortalFar = Number.isFinite(far) && far >= 1 && far <= 4 ? far : 1;
            if (!batches.has(key)) batches.set(key, {
                level, rows: [], group: item.model.group, cutPortal, cutPortalFar,
                distance: item.distance, selected: item.selected
            });
            batches.get(key).rows.push(item.matrix);
            triangles += level.triangles;
            count++;
        }
        let row = 0;
        for (const batch of batches.values()) {
            batch.byteOffset = row * 48;
            for (const matrix of batch.rows) combined.set(matrix, row++ * 12);
        }
        gl.useProgram(program);
        gl.bindVertexArray(vao);
        gl.activeTexture(gl.TEXTURE0 + 5);
        gl.uniform1i(uniforms.albedo, 5);
        gl.uniform1i(uniforms.detailMap, 8);
        // The terrain pass leaves its path colour bound on unit 8. The
        // scenery pass can also draw into that texture to project paths.
        gl.activeTexture(gl.TEXTURE8);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.uniform1i(uniforms.lineMap, 9);
        gl.uniform1i(uniforms.opacityMap, 10);
        gl.uniform1i(uniforms.smoothnessMap, 11);
        gl.uniform1i(uniforms.normalMap, 13);
        gl.uniform1i(uniforms.waterNoise, 14);
        gl.activeTexture(gl.TEXTURE15);
        gl.bindTexture(gl.TEXTURE_2D, reflection?.colour ?? null);
        gl.uniform1i(uniforms.shoreReflection, 15);
        gl.uniform1i(uniforms.hasShoreReflection, !!reflection);
        if (reflection) {
            gl.uniform2fv(uniforms.reflectionViewport, reflection.viewport);
        }
        gl.uniform1i(uniforms.hasWaterNoise, 0);
        gl.uniform1f(uniforms.waterTime, waterTime);
        if (!casting && enabled.has("Water")) {
            gl.activeTexture(gl.TEXTURE14);
            gl.uniform1i(uniforms.hasWaterNoise, bindTexture(source.waterNoise));
        }
        useProjection(uniforms, view, casting);
        gl.uniform1f(uniforms.decalExtent, decalExtent);
        gl.bindBuffer(gl.ARRAY_BUFFER, instances);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, combined.subarray(0, count * 12));
        const levels = new Set();
        let rendered = 0, renderedTriangles = 0, roadDetailParts = 0, selected = 0;
        const counts = {};
        const drawnBatches = new Set();
        const passes = casting || decalExtent ? [false] : [false, true];
        for (const blended of passes) {
            gl.uniform1i(uniforms.blended, blended);
            if (blended) {
                gl.enable(gl.BLEND);
                gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
                gl.depthMask(false);
            }
            const ordered = blended ? [...batches.values()].sort((a, b) => b.distance - a.distance) : batches.values();
            for (const batch of ordered) {
                const { level, rows, group, byteOffset } = batch;
                const parts = decalExtent ? level.parts : level.parts.filter(part => (part.alphaMode === "blend") === blended);
                if (!parts.length) continue;
                gl.bindBuffer(gl.ARRAY_BUFFER, instances);
                for (let i = 0; i < 4; i++) {
                    gl.enableVertexAttribArray(i + 2);
                    gl.vertexAttribPointer(i + 2, 3, gl.FLOAT, false, 48, byteOffset + i * 12);
                    gl.vertexAttribDivisor(i + 2, 1);
                }
                gl.uniform3fv(uniforms.baseColour, palettes[group]);
                gl.uniform1i(uniforms.selected, batch.selected ? 1 : 0);
                gl.uniform1f(uniforms.windTime, group === "Foliage" ? wind : 0);
                gl.uniform1i(uniforms.cutPortal, batch.cutPortal);
                gl.uniform1f(uniforms.cutPortalFar, batch.cutPortalFar);
                const surface = group === "Roads";
                gl.uniform1i(uniforms.groundSurface, surface);
                gl.uniform1i(uniforms.waterSurface, group === "Water");
                let drawn = false;
                for (const part of parts) {
                    const mesh = loadMesh(part, surface);
                    if (!mesh) continue;
                    // Instanced plant cards also use silhouette alpha on materials
                    // whose shader names do not carry the alpha-test suffix.
                    const cutout = !blended && (group === "Foliage" || part.alphaMode === "cutout" || part.cutout);
                    gl.activeTexture(gl.TEXTURE5);
                    const textured = (!casting || cutout) && group !== "Water" && bindTexture(part.texture);
                    const needsColourTexture = cutout || decalExtent || (blended && part.texture);
                    if (needsColourTexture && !textured) continue;
                    gl.activeTexture(gl.TEXTURE8);
                    const hasDetail = surface && textured && bindTexture(part.detail);
                    gl.uniform1i(uniforms.hasDetail, hasDetail);
                    if (hasDetail) {
                        gl.uniform2fv(uniforms.detailScale, part.detailScale ?? [12, 12]);
                        roadDetailParts++;
                    }
                    gl.activeTexture(gl.TEXTURE9);
                    const hasLine = !casting && bindTexture(part.line);
                    const lineTransform = hasLine && part.lineTransform;
                    const hasLineTransform = Array.isArray(lineTransform) && lineTransform.length === 4 && lineTransform.every(Number.isFinite);
                    gl.uniform1i(uniforms.transformLineUv, hasLineTransform);
                    if (hasLineTransform) gl.uniform4fv(uniforms.lineTransform, lineTransform);
                    gl.activeTexture(gl.TEXTURE10);
                    const hasOpacity = bindTexture(part.opacity);
                    if (part.opacity && !hasOpacity) continue;
                    gl.activeTexture(gl.TEXTURE11);
                    const hasSmoothness = !casting && bindTexture(part.smoothness);
                    gl.activeTexture(gl.TEXTURE13);
                    const hasNormal = textured && quality >= 0.7 && level.native <= 2 && !casting && !decalExtent && bindTexture(part.normal);
                    gl.uniform1i(uniforms.hasTexture, textured);
                    const tint = part.tint;
                    if (tint) gl.uniform3f(uniforms.materialTint, tint[0] ** (1 / 2.2), tint[1] ** (1 / 2.2), tint[2] ** (1 / 2.2));
                    else gl.uniform3f(uniforms.materialTint, 1, 1, 1);
                    gl.uniform1i(uniforms.hasLine, hasLine);
                    gl.uniform1i(uniforms.hasOpacity, hasOpacity);
                    gl.uniform1i(uniforms.opacityAlpha, hasOpacity && part.opacityChannel === "alpha");
                    const factor = Number.isFinite(part.opacityFactor) ? Math.max(0, Math.min(1, part.opacityFactor)) : 1;
                    gl.uniform1f(uniforms.opacityFactor, factor);
                    gl.uniform1i(uniforms.hasSmoothness, hasSmoothness);
                    gl.uniform1i(uniforms.hasNormal, hasNormal);
                    gl.uniform1i(uniforms.cutout, cutout);
                    const smoothCutout = (cutout || hasOpacity) && multisample && !casting && !blended && !decalExtent && !view.mirrored;
                    gl.uniform1i(uniforms.smoothCutout, smoothCutout);
                    const offset = surface || blended;
                    if (offset) {
                        gl.enable(gl.POLYGON_OFFSET_FILL);
                        gl.polygonOffset(blended ? -0.3 : -0.15, blended ? -8 : -3);
                    }
                    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vbo);
                    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.ibo);
                    gl.enableVertexAttribArray(0);
                    gl.enableVertexAttribArray(1);
                    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, mesh.stride, 0);
                    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, mesh.stride, 12);
                    if (part.line) {
                        gl.enableVertexAttribArray(6);
                        gl.vertexAttribPointer(6, 2, gl.FLOAT, false, mesh.stride, 20);
                    } else gl.disableVertexAttribArray(6);
                    if (part.vertexNormals) {
                        gl.enableVertexAttribArray(7);
                        gl.vertexAttribPointer(7, 3, gl.SHORT, true, mesh.stride, mesh.normalOffset);
                    } else gl.disableVertexAttribArray(7);
                    if (smoothCutout) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
                    gl.drawElementsInstanced(gl.TRIANGLES, part.indices, part.indexBytes === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, 0, rows.length);
                    if (smoothCutout) gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
                    if (offset) gl.disable(gl.POLYGON_OFFSET_FILL);
                    drawn = true;
                    renderedTriangles += part.indices * rows.length / 3;
                }
                if (drawn && !drawnBatches.has(batch)) {
                    drawnBatches.add(batch);
                    rendered += rows.length;
                    if (batch.selected) selected += rows.length;
                    levels.add(level.native);
                    counts[group] = (counts[group] ?? 0) + rows.length;
                }
            }
            if (blended) {
                gl.depthMask(true);
                gl.disable(gl.BLEND);
            }
        }
        gl.bindVertexArray(null);
        gl.activeTexture(gl.TEXTURE0);
        if (workPending) requestFrame();
        return { count: rendered, levels: [...levels].sort((a, b) => a - b), triangles: renderedTriangles, counts, roadDetailParts, selected };
    }

    return {
        get bytes() { return memory + instanceBytes; },
        setLimit(next) {
            frame++;
            limit = Math.max(0, next - instanceBytes);
            textureLimit = limit >= 768 * 1024 ** 2 ? Math.min(2048, gpuTextureLimit)
                : limit >= 128 * 1024 ** 2 ? 1024 : 512;
            for (const [key, entry] of cache) {
                if (entry.texture && entry.size !== Math.min(entry.originalSize, textureMax(key))) {
                    entry.free();
                    memory -= entry.bytes;
                    cache.delete(key);
                }
            }
            trim(limit);
        },
        get hasReflectiveWater() { return waterBounds.length > 0; },
        get hasWater() { return batchesByTile.some(tile => tile[3]); },
        get hasMotion() { return tracks.length > 0; },
        movingInstances(seconds) { return tracks.map(track => sampleWorldMotion(track, seconds)); },
        namedPlacements,
        get streamStatus() { return { pending: meshRequests.size + loading, missing: assets ? missingMeshes + badTextures.size : 0 }; },
        reflectionHeight,
        coversGround,
        draw,
        destroy() {
            alive = false;
            transport?.abort();
            receivedMeshes.clear();
            frame++;
            trim(0);
            gl.deleteBuffer(instances);
            gl.deleteVertexArray(vao);
            gl.deleteProgram(program);
        }
    };
}
