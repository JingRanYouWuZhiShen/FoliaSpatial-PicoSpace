import * as THREE from 'three';
import {
    DIORAMA_PARTICLE_DENSITY_MAX,
    DIORAMA_PARTICLE_DENSITY_MIN,
    DIORAMA_PARTICLE_DENSITY_STEP,
} from '../../../types';
import {
    DIORAMA_PARTICLE_AUDIO_SCALE_MAX,
    DIORAMA_STEP_DISTANCE,
    hashSeed,
    seededUnit,
    type DioramaVec,
} from './cameraPath';
import { type DioramaParticleClusterAnchor } from './dioramaGeometry';
import {
    DIORAMA_PARTICLE_CORRIDOR_RADIUS,
    type DioramaParticleCorridorSpan,
} from './dioramaParticleCorridor';
import { buildDioramaStructuredSurface } from './dioramaParticleSurfaces';

// src/components/visualizer/diorama/dioramaParticleModel.ts
// Builds the deterministic point buffers for BOTH geometry modes (formation clouds and the path tunnel)
// against one shared attribute layout, and owns the shared audio-response shaping + performance cap.
// Keeping one layout means a single shader/material renders whichever mode is active.
export const DIORAMA_MAX_PARTICLE_POINTS = 65536;
// Per-unit point counts are FIXED (they only follow the density slider), NOT divided by how many units
// are currently mounted. That is the fix for the abrupt re-tessellation on every line advance: a given
// cloud/tunnel-section tessellates identically no matter how many neighbours are on screen, so the
// overlapping region is pixel-identical frame to frame and the mounted window can slide without a jump.
const DIORAMA_MAX_CLOUD_POINTS_PER_CLUSTER = 1024;
const DIORAMA_MAX_CORRIDOR_POINTS_PER_SPAN = 2048;
/** Uniform 35% vertex downsampling (retains 65% of lattice budget) for airy, translucent VR nebula density. */
export const DIORAMA_VERTEX_SAMPLE_RATIO = 0.65;

const FAMILY_INDEX: Record<DioramaParticleClusterAnchor['kind'], number> = {
    box: 0,
    sphere: 1,
    cone: 2,
    torus: 3,
};

// Shared attribute layout consumed by dioramaParticleShaders.ts. Every point carries a base local
// offset from its anchor, a unit displacement direction, the anchor it breathes around, a scale pair,
// a palette/noise phase and a small style triple. Nothing mode-specific leaks into the shader.
export interface DioramaParticleGeometryData {
    positions: Float32Array;   // vec3 base local offset from anchor
    normals: Float32Array;     // vec3 unit displacement direction
    anchors: Float32Array;     // vec3 world centre to translate + pulse around
    // vec3 (uniformScale, yStretch, localRadius). localRadius is the primitive's OWN size in its local
    // units (~0.7 for a cloud lattice, the tunnel radius for the corridor). The shader displaces by a
    // fraction of it, so one amplitude number reads the same on a small cloud and on the tunnel.
    scales: Float32Array;
    phases: Float32Array;      // float palette + ripple phase
    styles: Float32Array;      // vec3 (familyIndex, colorSlot, isFar)
    // vec2 wave coordinate (w1, w2). Neighbouring points get near-identical values, so the shader's
    // coherent travelling-wave field moves them together instead of scattering them independently.
    // Corridor: (longitudinal-along-tunnel, ring-angle). Clouds: (in-cluster plane projections).
    waves: Float32Array;
    pointCount: number;
    pointsPerUnit: number;     // points per cluster (clouds) or per span (corridor)
    /**
     * The coarsest neighbour gap in this buffer, in the unit space the shader reads its ripple field in
     * (radius-normalised for both modes). Drives the shader's wavenumber ceiling - see resolveWaveNumberMax.
     */
    spacing: number;
}

const normalizeDensity = (density: number): number => {
    const clamped = Math.min(DIORAMA_PARTICLE_DENSITY_MAX, Math.max(DIORAMA_PARTICLE_DENSITY_MIN, density));
    return Math.max(
        DIORAMA_PARTICLE_DENSITY_MIN,
        Math.floor(clamped / DIORAMA_PARTICLE_DENSITY_STEP) * DIORAMA_PARTICLE_DENSITY_STEP,
    );
};

/**
 * The shortest wavelength a lattice of this spacing can carry, as a wavenumber (k = 2*PI/wavelength).
 * Four samples per wavelength is the practical floor: at two (true Nyquist) neighbouring points land on
 * opposite phases and a crest reads as scattered dots, which is exactly the artefact we must not produce.
 * Because it is derived from the ACTUAL lattice, the density slider now raises and lowers the detail
 * ceiling honestly instead of us hard-coding a number that only holds at one density.
 */
export const resolveWaveNumberMax = (spacing: number): number => (
    (Math.PI * 2) / Math.max(1e-4, spacing * 4)
);

const allocate = (pointCount: number, pointsPerUnit: number, spacing: number): DioramaParticleGeometryData => ({
    positions: new Float32Array(pointCount * 3),
    normals: new Float32Array(pointCount * 3),
    anchors: new Float32Array(pointCount * 3),
    scales: new Float32Array(pointCount * 3),
    phases: new Float32Array(pointCount),
    styles: new Float32Array(pointCount * 3),
    waves: new Float32Array(pointCount * 2),
    pointCount,
    pointsPerUnit,
    spacing,
});

const writeStyle = (data: DioramaParticleGeometryData, index: number, family: number, colorSlot: number, isFar: number) => {
    const offset = index * 3;
    data.styles[offset] = family;
    data.styles[offset + 1] = colorSlot;
    data.styles[offset + 2] = isFar;
};

const MAX_SLICE_CACHE_ENTRIES = 128;
const cloudSliceCache = new Map<string, DioramaParticleGeometryData>();
const corridorSliceCache = new Map<string, DioramaParticleGeometryData>();

const copySliceInto = (dst: DioramaParticleGeometryData, dstPointOffset: number, slice: DioramaParticleGeometryData) => {
    const count = slice.pointCount;
    if (count <= 0) return;
    dst.positions.set(slice.positions, dstPointOffset * 3);
    dst.normals.set(slice.normals, dstPointOffset * 3);
    dst.anchors.set(slice.anchors, dstPointOffset * 3);
    dst.scales.set(slice.scales, dstPointOffset * 3);
    dst.phases.set(slice.phases, dstPointOffset);
    dst.styles.set(slice.styles, dstPointOffset * 3);
    dst.waves.set(slice.waves, dstPointOffset * 2);
};

const getOrBuildCloudClusterSlice = (
    cluster: DioramaParticleClusterAnchor,
    budget: number,
): DioramaParticleGeometryData => {
    const cacheKey = `${cluster.particleSeed}|${budget}|${cluster.position.x.toFixed(3)},${cluster.position.y.toFixed(3)},${cluster.position.z.toFixed(3)}|${cluster.scale.toFixed(4)}|${cluster.stretchY.toFixed(4)}|${cluster.colorSlot}|${cluster.layer}`;
    const cached = cloudSliceCache.get(cacheKey);
    if (cached) {
        cloudSliceCache.delete(cacheKey);
        cloudSliceCache.set(cacheKey, cached);
        return cached;
    }

    const surface = buildDioramaStructuredSurface(cluster.kind, budget, cluster.stretchY);
    const slice = allocate(surface.count, budget, surface.spacing);
    const seed = hashSeed(`${cluster.particleSeed}|${cluster.kind}`);
    const clusterPhase = seededUnit(seed + 31) * Math.PI * 2;
    const family = FAMILY_INDEX[cluster.kind];
    const isFar = cluster.layer === 'far' ? 1 : 0;

    for (let pointIndex = 0; pointIndex < surface.count; pointIndex += 1) {
        const v = pointIndex * 3;
        const px = surface.positions[v];
        const py = surface.positions[v + 1];
        const pz = surface.positions[v + 2];
        slice.positions[v] = px;
        slice.positions[v + 1] = py;
        slice.positions[v + 2] = pz;
        slice.normals[v] = surface.normals[v];
        slice.normals[v + 1] = surface.normals[v + 1];
        slice.normals[v + 2] = surface.normals[v + 2];
        slice.anchors[v] = cluster.position.x;
        slice.anchors[v + 1] = cluster.position.y;
        slice.anchors[v + 2] = cluster.position.z;
        slice.scales[v] = cluster.scale;
        slice.scales[v + 1] = cluster.stretchY;
        slice.scales[v + 2] = surface.radius;
        slice.phases[pointIndex] = clusterPhase;
        slice.waves[pointIndex * 2] = clusterPhase + (px + pz * 0.6) * 2.2;
        slice.waves[pointIndex * 2 + 1] = clusterPhase * 0.7 + py * 2.6;
        writeStyle(slice, pointIndex, family, cluster.colorSlot, isFar);
    }

    cloudSliceCache.set(cacheKey, slice);
    if (cloudSliceCache.size > MAX_SLICE_CACHE_ENTRIES) {
        const oldestKey = cloudSliceCache.keys().next().value;
        if (oldestKey !== undefined) cloudSliceCache.delete(oldestKey);
    }
    return slice;
};

/** Expands each visible formation anchor into a deterministic surface lattice (the 'clouds' mode). */
export const buildDioramaCloudGeometryData = (
    clusters: DioramaParticleClusterAnchor[],
    density: number,
): DioramaParticleGeometryData => {
    const rawBudget = normalizeDensity(Math.min(density, DIORAMA_MAX_CLOUD_POINTS_PER_CLUSTER));
    const budget = Math.max(64, Math.round(rawBudget * DIORAMA_VERTEX_SAMPLE_RATIO));
    const slices = clusters.map((cluster) => getOrBuildCloudClusterSlice(cluster, budget));
    const pointCount = slices.reduce((sum, slice) => sum + slice.pointCount, 0);
    const spacing = slices.reduce((widest, slice) => Math.max(widest, slice.spacing), 0);
    const data = allocate(pointCount, budget, spacing);

    let offset = 0;
    for (let i = 0; i < slices.length; i += 1) {
        copySliceInto(data, offset, slices[i]);
        offset += slices[i].pointCount;
    }
    return data;
};

const normalizeVec = (x: number, y: number, z: number): DioramaVec => {
    const length = Math.hypot(x, y, z) || 1;
    return { x: x / length, y: y / length, z: z / length };
};

// Ring segment count grows with the per-span budget so the tunnel wall stays evenly tessellated at
// every density without ever exceeding it.
const resolveRingSegments = (pointsPerSpan: number): number => (
    Math.max(12, Math.min(256, Math.round(Math.sqrt(pointsPerSpan * 2.4))))
);

const getOrBuildCorridorSpanSlice = (
    span: DioramaParticleCorridorSpan,
    rings: number,
    ringSegments: number,
    radius: number,
    spanUnits: number,
    spacing: number,
): DioramaParticleGeometryData => {
    const perSpan = ringSegments * rings;
    const cacheKey = `${span.pathStart}|${rings}x${ringSegments}|${radius.toFixed(2)}|${span.start.x.toFixed(3)},${span.start.y.toFixed(3)},${span.start.z.toFixed(3)}|${span.end.x.toFixed(3)},${span.end.y.toFixed(3)},${span.end.z.toFixed(3)}`;
    const cached = corridorSliceCache.get(cacheKey);
    if (cached) {
        corridorSliceCache.delete(cacheKey);
        corridorSliceCache.set(cacheKey, cached);
        return cached;
    }

    const slice = allocate(perSpan, perSpan, spacing);
    let target = 0;
    for (let ring = 0; ring < rings; ring += 1) {
        const t = rings > 1 ? ring / (rings - 1) : 0.5;
        const cx = span.start.x + (span.end.x - span.start.x) * t;
        const cy = span.start.y + (span.end.y - span.start.y) * t;
        const cz = span.start.z + (span.end.z - span.start.z) * t;
        const right = normalizeVec(
            span.startRight.x + (span.endRight.x - span.startRight.x) * t,
            span.startRight.y + (span.endRight.y - span.startRight.y) * t,
            span.startRight.z + (span.endRight.z - span.startRight.z) * t,
        );
        const up = normalizeVec(
            span.startUp.x + (span.endUp.x - span.startUp.x) * t,
            span.startUp.y + (span.endUp.y - span.startUp.y) * t,
            span.startUp.z + (span.endUp.z - span.startUp.z) * t,
        );
        const longitudinal = span.pathStart + t;
        for (let segment = 0; segment < ringSegments; segment += 1) {
            const angle = (segment / ringSegments) * Math.PI * 2;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const radial = normalizeVec(
                right.x * cos + up.x * sin,
                right.y * cos + up.y * sin,
                right.z * cos + up.z * sin,
            );
            const v = target * 3;
            slice.positions[v] = radial.x * radius;
            slice.positions[v + 1] = radial.y * radius;
            slice.positions[v + 2] = radial.z * radius;
            slice.normals[v] = radial.x;
            slice.normals[v + 1] = radial.y;
            slice.normals[v + 2] = radial.z;
            slice.anchors[v] = cx;
            slice.anchors[v + 1] = cy;
            slice.anchors[v + 2] = cz;
            slice.scales[v] = 1;
            slice.scales[v + 1] = 1;
            slice.scales[v + 2] = radius;
            slice.phases[target] = longitudinal * 1.7;
            slice.waves[target * 2] = longitudinal * spanUnits;
            slice.waves[target * 2 + 1] = angle;
            writeStyle(slice, target, 3, (Math.round(span.pathStart) + ring) % 2, 0);
            target += 1;
        }
    }

    corridorSliceCache.set(cacheKey, slice);
    if (corridorSliceCache.size > MAX_SLICE_CACHE_ENTRIES) {
        const oldestKey = corridorSliceCache.keys().next().value;
        if (oldestKey !== undefined) corridorSliceCache.delete(oldestKey);
    }
    return slice;
};

/**
 * Sweeps a regular ring grid straight along the mounted path spans (the 'corridor' mode). Ring centres
 * ride the exact path centres and the radius is constant, so the tunnel is a true cylinder that can
 * never drift, tilt off the path or morph. Deterministic: identical spans yield identical buffers.
 */
export const buildDioramaCorridorGeometryData = (
    spans: DioramaParticleCorridorSpan[],
    density: number,
    radius = DIORAMA_PARTICLE_CORRIDOR_RADIUS,
): DioramaParticleGeometryData => {
    const activeSpans = spans.filter((span) => span.enabled);
    const spanCount = activeSpans.length;
    const rawPointsPerSpan = normalizeDensity(Math.min(density, DIORAMA_MAX_CORRIDOR_POINTS_PER_SPAN));
    const pointsPerSpan = Math.max(64, Math.round(rawPointsPerSpan * DIORAMA_VERTEX_SAMPLE_RATIO));
    const ringSegments = resolveRingSegments(pointsPerSpan);
    const rings = Math.max(1, Math.floor(pointsPerSpan / ringSegments));
    const perSpan = ringSegments * rings;
    const pointCount = spanCount * perSpan;
    const spanUnits = DIORAMA_STEP_DISTANCE / radius;
    const spacing = Math.max(spanUnits / Math.max(1, rings), (Math.PI * 2) / ringSegments);
    const data = allocate(pointCount, perSpan, spacing);

    let offset = 0;
    for (let i = 0; i < activeSpans.length; i += 1) {
        const slice = getOrBuildCorridorSpanSlice(activeSpans[i], rings, ringSegments, radius, spanUnits, spacing);
        copySliceInto(data, offset, slice);
        offset += slice.pointCount;
    }
    return data;
};

/** Single draw-call geometry for either mode; the owner disposes it when replaced or unmounted. */
export const createDioramaBufferGeometry = (data: DioramaParticleGeometryData): THREE.BufferGeometry => {
    const geometry = new THREE.BufferGeometry();
    return updateDioramaBufferGeometry(geometry, data);
};

/**
 * Reuses a persistent THREE.BufferGeometry and its WebGL VBOs across lyric line advances via sub-buffer
 * updates + setDrawRange, avoiding glGenBuffers/glDeleteBuffers + VAO rebuild hitches on every line cut.
 */
export const updateDioramaBufferGeometry = (
    existing: THREE.BufferGeometry | null,
    data: DioramaParticleGeometryData,
): THREE.BufferGeometry => {
    const geometry = existing ?? new THREE.BufferGeometry();
    const currentPhaseAttr = geometry.getAttribute('aPhase') as THREE.BufferAttribute | undefined;
    const currentCapacity = currentPhaseAttr ? currentPhaseAttr.count : 0;

    if (currentCapacity < data.pointCount || currentCapacity === 0) {
        const nextCapacity = Math.max(
            2048,
            data.pointCount + 4096,
            Math.ceil(data.pointCount * 1.3),
        );
        const makeDynamicAttr = (src: Float32Array, itemSize: number) => {
            const buf = new Float32Array(nextCapacity * itemSize);
            buf.set(src);
            const attr = new THREE.BufferAttribute(buf, itemSize);
            attr.setUsage(THREE.DynamicDrawUsage);
            return attr;
        };
        geometry.setAttribute('position', makeDynamicAttr(data.positions, 3));
        geometry.setAttribute('aNormal', makeDynamicAttr(data.normals, 3));
        geometry.setAttribute('aAnchor', makeDynamicAttr(data.anchors, 3));
        geometry.setAttribute('aScale', makeDynamicAttr(data.scales, 3));
        geometry.setAttribute('aPhase', makeDynamicAttr(data.phases, 1));
        geometry.setAttribute('aStyle', makeDynamicAttr(data.styles, 3));
        geometry.setAttribute('aWave', makeDynamicAttr(data.waves, 2));
        geometry.setDrawRange(0, data.pointCount);
        return geometry;
    }

    const syncAttr = (name: string, src: Float32Array, itemSize: number) => {
        const attr = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
        if (!attr) return;
        (attr.array as Float32Array).set(src);
        attr.clearUpdateRanges();
        if (data.pointCount > 0) {
            attr.addUpdateRange(0, data.pointCount * itemSize);
        }
        attr.needsUpdate = true;
    };

    if (data.pointCount > 0) {
        syncAttr('position', data.positions, 3);
        syncAttr('aNormal', data.normals, 3);
        syncAttr('aAnchor', data.anchors, 3);
        syncAttr('aScale', data.scales, 3);
        syncAttr('aPhase', data.phases, 1);
        syncAttr('aStyle', data.styles, 3);
        syncAttr('aWave', data.waves, 2);
    }
    geometry.setDrawRange(0, data.pointCount);
    return geometry;
};

export const stepDioramaEnvelope = (
    current: number,
    target: number,
    attack: number,
    release: number,
    delta: number,
): number => current + (target - current) * (1 - Math.exp(-(target > current ? attack : release) * delta));

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * Per-band tracker that separates the two signals the geometry needs, and - crucially - does NOT lose
 * sensitivity to a beat that keeps playing.
 *
 * The previous model was `onset = level - EMA(level)`. A single symmetric EMA converges to the MEAN of
 * its input, so under a steady kick pattern the reference climbed toward the kick itself and the onset
 * shrank away: the drums were still there, the geometry had simply decided they were the new background.
 * (It also started at 0, so the first seconds read `onset = level` - a full-scale spike. That inflated
 * opening was the "normal" the rest of the song then appeared to decay away from. Both halves of the
 * reported symptom came from this one line.)
 *
 * Instead we track the band's VALLEY and its PEAK separately, each asymmetric:
 *
 *   floor - rises slowly, falls fast. A kick is too brief to drag it up, so it settles in the gaps
 *           BETWEEN kicks. `fast - floor` is then the kick's full height, forever, however long the
 *           pattern runs. When the drums actually stop, the floor drops out from under it within ~0.25s
 *           and the response falls away on its own - so this stays honest, not a latch.
 *   peak  - rises fast, falls slowly (~3.5s of memory). This is the only adaptive part, and it can only
 *           adapt to how loud the SONG is, which is what it is for. Its fall is bounded and MIN_RANGE
 *           stops a near-silent passage from being normalised back up into full-scale flicker.
 *
 * transient = (fast - floor) / (peak - floor): the kick, normalised against the band's own live dynamic
 *             range. Loudness-invariant, and constant under a constant beat.
 * sustained = fast / peak: how present this band is relative to the song, which does NOT self-cancel
 *             (a held bass note keeps reading high) - the continuous-energy signal.
 */
export interface DioramaBandTracker {
    fast: number;
    floor: number;
    peak: number;
    /** Schmitt trigger: true once a transient crossed the high edge, until it falls back under the low. */
    armed: boolean;
    primed: boolean;
}

export const createDioramaBandTracker = (): DioramaBandTracker => ({
    fast: 0, floor: 0, peak: 0, armed: false, primed: false,
});

const FAST_ATTACK = 22;
const FAST_RELEASE = 7;
/**
 * The floor's rise has to clear a real range: slow enough that a hit cannot drag it up to itself, fast
 * enough to SETTLE into the gaps of a dense band. Too slow and a continuous band (sustained hi-hats) never
 * lets the floor reach its valleys, the transient never falls back to the re-arm level, and the trigger
 * latches armed - measurably zero onsets in 40s at 0.35, against ~3.7/s at 2.0. A 2 Hz kick reads
 * identically either way (its gaps are long), so one value serves every band; 2.5 keeps margin over the
 * cliff between 1.4 and 2.0.
 */
const FLOOR_RISE = 2.5;
const FLOOR_FALL = 4;
const PEAK_RISE = 9;
const PEAK_FALL = 0.28;
/** Floors both denominators, so a silent or near-silent band can never be amplified into noise. */
const MIN_RANGE = 0.12;
const MIN_PEAK = 0.22;
/** Hysteresis. One ripple per hit: fire crossing HIGH, re-arm only after falling back under LOW. */
const TRIGGER_HIGH = 0.42;
const TRIGGER_LOW = 0.2;

export interface DioramaBandSignal {
    /** 0..1 kick/transient strength, normalised against the band's own dynamic range. */
    transient: number;
    /** 0..1 continuous energy in this band relative to the song's loudness. */
    sustained: number;
    /** True on the single frame a hit crosses the trigger - the only thing that spawns a ripple. */
    onset: boolean;
}

export const stepDioramaBandTracker = (
    state: DioramaBandTracker,
    level: number,
    delta: number,
): DioramaBandSignal => {
    const safe = clamp01(level);
    if (!state.primed) {
        // Start ON the signal, not at zero: otherwise the first frames read a full-scale transient that
        // nothing later in the song can match.
        state.fast = safe;
        state.floor = safe;
        state.peak = safe;
        state.primed = true;
    } else {
        state.fast = stepDioramaEnvelope(state.fast, safe, FAST_ATTACK, FAST_RELEASE, delta);
        state.floor = stepDioramaEnvelope(state.floor, safe, FLOOR_RISE, FLOOR_FALL, delta);
        state.peak = stepDioramaEnvelope(state.peak, safe, PEAK_RISE, PEAK_FALL, delta);
    }
    const range = Math.max(MIN_RANGE, state.peak - state.floor);
    const transient = clamp01((state.fast - state.floor) / range);
    const sustained = clamp01(state.fast / Math.max(MIN_PEAK, state.peak));
    let onset = false;
    if (!state.armed && transient >= TRIGGER_HIGH) {
        state.armed = true;
        onset = true;
    } else if (state.armed && transient <= TRIGGER_LOW) {
        state.armed = false;
    }
    return { transient, sustained, onset };
};

/**
 * Each band spawns its OWN SCALE of ripple, so a track never reads as one size of bump at one speed:
 * bass throws slow, wide, long-wavelength swells across the whole shape; treble flicks small, fast, tight
 * ones. Widths and speeds are in units of the geometry's own radius, and the corridor's surface distance
 * is measured in the same units, so one set of numbers drives both modes.
 *
 * Strengths are stated BEFORE the packet's own envelopes, which measurably swallow ~80% of them (the
 * Gaussian width, the age decay and the distance decay all multiply in), so they read far higher than the
 * swell they actually produce - a peak here lands near a full-strength wavefront, not 4x one.
 *
 * Wavenumbers are a REQUEST, not a promise: the shader clamps each against the buffer's real lattice
 * spacing (uWaveNumberMax), because a wavelength under ~4 lattice steps puts neighbouring points on
 * opposite phases and the crest breaks into what reads as random scatter. The bands stay distinct through
 * speed, width and strength regardless, which is where the difference actually shows anyway.
 */
export const RIPPLE_BANDS = [
    { band: 'bass' as const, strength: 1.45, speed: 0.9, width: 0.66, wavenumber: 3.4 },
    { band: 'mid' as const, strength: 0.9, speed: 1.6, width: 0.36, wavenumber: 5.5 },
    { band: 'treble' as const, strength: 0.5, speed: 2.5, width: 0.22, wavenumber: 9 },
];

/**
 * Slots each band owns in the pool. Round-robin across ONE shared pool let a busy hi-hat evict a bass
 * swell that was still at full height - a pop. With a private range, a ripple can only ever be replaced
 * by the next ripple of its OWN band, so a bass wave lives ~3 kicks (well past its own decay) whatever
 * the treble is doing. This is also the cap on new sources per unit time that the geometry can carry.
 */
export const RIPPLE_SLOTS_PER_BAND = 3;

/**
 * Live ripple sources carried at once. DERIVED, never written by hand: the shader's uniform array, the
 * material's uniform buffers and the CPU pool must all be this long, and a band spawning at slot
 * `bandIndex * RIPPLE_SLOTS_PER_BAND + cursor` indexes straight into it. A hand-written count that
 * disagreed with the bands would put a whole band's writes past the end of the Float32Array, where
 * TypedArrays swallow them silently - no error, no crash, just a band that stops moving the geometry.
 * Deriving it means adding a band or a slot cannot desynchronise anything.
 */
export const DIORAMA_RIPPLE_COUNT = RIPPLE_BANDS.length * RIPPLE_SLOTS_PER_BAND;

const smoothstep = (edge0: number, edge1: number, value: number): number => {
    const amount = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
    return amount * amount * (3 - 2 * amount);
};

export interface DioramaParticleAudioResponse {
    flowSpeed: number;
    clusterPulse: number;
}

/**
 * The two whole-body behaviours, each fed by the signal that actually belongs to it: the tunnel's drift
 * rides SUSTAINED bass (a loud passage moves the world along), while the beat scale rides the TRANSIENT
 * (a kick is an event, not a level). Feeding the pulse a sustained value would hold it up through a loud
 * passage and erase the beat, which is the same mistake the old baseline made one layer down.
 */
export const resolveDioramaParticleAudioResponse = (
    bass: DioramaBandSignal,
    mid: DioramaBandSignal,
): DioramaParticleAudioResponse => ({
    // Restrained bass-driven flow acceleration so bass drops never read as a sudden camera lunge in VR.
    flowSpeed: Math.min(0.65, 0.32 + clamp01(bass.sustained) * 0.28),
    // Micro-breath only: spatial wave propagation carries the rhythm without pumping the whole cloud's scale.
    clusterPulse: Math.min(
        DIORAMA_PARTICLE_AUDIO_SCALE_MAX,
        1 + smoothstep(0.15, 0.92, bass.transient) * 0.03 + smoothstep(0.2, 0.95, mid.transient) * 0.015,
    ),
});

/**
 * Zero whole-body beat pulse on the CORRIDOR: pumping the tunnel radius around the user optically mimics
 * a beat-triggered camera FOV punch in VR headsets. All corridor rhythm is carried locally by wall ripples.
 */
export const DIORAMA_CORRIDOR_PULSE_SHARE = 0;

/**
 * The whole-body scale the beat asks for this frame, per mode. Kept whole for the clouds; on the
 * corridor only DIORAMA_CORRIDOR_PULSE_SHARE of it survives.
 */
export const resolveDioramaPulseTarget = (
    clusterPulse: number,
    gain: number,
    isCorridor: boolean,
): number => 1 + (clusterPulse - 1) * gain * (isCorridor ? DIORAMA_CORRIDOR_PULSE_SHARE : 1);

export interface DioramaParticleElasticState {
    value: number;
    velocity: number;
}

export const createDioramaParticleElasticState = (): DioramaParticleElasticState => ({
    value: 1,
    velocity: 0,
});

/**
 * Frame-rate independent exponential damping (THREE.MathUtils.damp) replacing the former under-damped
 * bouncing spring, eliminating post-beat scale oscillation at 90Hz/120Hz.
 */
export const stepDioramaParticleElasticResponse = (
    state: DioramaParticleElasticState,
    target: number,
    delta: number,
): number => {
    const dt = Math.min(0.05, Math.max(0, delta));
    const safeTarget = Math.min(DIORAMA_PARTICLE_AUDIO_SCALE_MAX, Math.max(0.96, target));
    state.value = THREE.MathUtils.damp(state.value, safeTarget, 3.2, dt);
    state.velocity = 0;
    return state.value;
};
