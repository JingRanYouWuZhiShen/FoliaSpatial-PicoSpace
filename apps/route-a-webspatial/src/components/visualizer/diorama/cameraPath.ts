// src/components/visualizer/diorama/cameraPath.ts
// Pure helpers for a procedural 3D lyric flythrough. The stack of ideas:
//
// 1. A WINDING PATH (buildDioramaPath): a "turtle" walks forward one step per lyric line while its
//    heading yaws/pitches by seeded oscillations, so the corridor banks and snakes (never doubling
//    back). Each line gets a local FRAME (forward/right/up) that text, camera and geometry compose in.
//
// 2. FREE TEXT PLACEMENT (getDioramaTextPlacement): a lyric line is NOT pinned to the path centerline -
//    it gets a seeded offset off the path, its own scale, an in-plane roll and a slight yaw, plus a
//    compositional look-offset so it can sit off-centre in frame. The camera aims at wherever the line
//    actually landed and the formation is grown around it, so everything still frames the words - but
//    the corridor reads as staged typography in space, not a teleprompter.
//
// 3. SHOT LANGUAGE (getDioramaShot / resolveShotOffset): each line is assigned one cinematic move
//    (10 kinds: push-in / pull-back / orbit / track / crane / hold / swell / spiral / pendulum /
//    flyby) chosen from the line's own character (chorus, length, section, note lengths), expressed as
//    a camera offset in the line's local frame. The CameraRig SmoothDamps between shots, so the
//    techniques stay varied but the transitions stay smooth. Audio does NOT drive the camera - the
//    move curves stay clean; audio expresses itself in the geometry/light instead.
//
// 4. PROCEDURAL FORMATIONS (buildFormation): each line grows a deliberate geometric set-piece matched
//    to its shot (ring for orbit, gate pillars for push-in, colonnade for track, arch for crane, helix
//    for spiral, ...). Formation pieces share one primitive family per line (architectural consistency,
//    not primitive soup), get vertical stretch for pillars/rods, are pushed apart when they overlap,
//    keep a lateral clearance belt around the text, and always sit at/behind the text plane so they can
//    never cover the words. Deterministic per line/seed, like a game seeding a level.
//
// 5. LIFECYCLE (resolveShapeLifeOpacity): shapes are born out of the distance haze (fade in as they
//    approach) and gracefully dissolve if the camera flies too close - so there is no pop-in at the
//    window edge and never a mesh smearing across the lens during a pass-through.
//
// Kept free of Three.js objects so the math stays unit-testable; the R3F components consume these each
// frame. All motion scales come from DioramaMotionParams (tuning + theme sub-modes).

import { DEFAULT_DIORAMA_TUNING, type DioramaTuning, type Line, type Theme } from '../../../types';

/** Nominal 3D step spacing per lyric line (used by corridor/mote window sizing). */
export const DIORAMA_STEP_DISTANCE = 9;
/** Forward depth advance along each frame's heading; pairs with lateral tail-to-head relay step (~2.0) to span ~8.6-9.0 units. */
export const DIORAMA_FORWARD_STEP = 8.35;
/** Average lateral relay drift per step used when extending tunnel/mote frames past the first/last lyric line. */
export const DIORAMA_RELAY_EXTENSION_R = 1.85;
/** Max heading yaw / pitch (radians) the path bends by. Restrained low-frequency arcs prevent S/Z corridor whipping. */
export const DIORAMA_MAX_YAW = 0.54;
export const DIORAMA_MAX_PITCH = 0.26;
/** Distance the camera trails behind the read-head (its hero framing distance). Below the step distance
 * so a line is passed once its move completes rather than staying stacked in front. */
export const DIORAMA_HERO_DISTANCE = 5.2;
/** Base height the camera rides above the read-head (in the line's local up). */
export const DIORAMA_CAMERA_LIFT = 0.5;
/** Fraction of the visible frame the camera may use to truck after the sung word while still keeping a
 * short line fully in view. */
export const DIORAMA_SAFE_FRAME_FRACTION = 0.92;
/** Base amplitudes (world units) of the faint idle drift added ON TOP of the active shot as a hand-held
 * breath. Kept restrained for 90Hz/120Hz VR comfort - the distinct SHOT is the main motion. */
export const DIORAMA_SWAY_AMP = 0.24;
export const DIORAMA_LIFT_AMP = 0.22;
export const DIORAMA_DIST_AMP = 0.28;
/** If the camera falls this far behind its pose (a seek jumps the read-head many lines), snap instead
 * of flying across the whole song to catch up. */
export const DIORAMA_SNAP_DISTANCE = 34;
/** Per-line lyric text transform bounds (see getDioramaTextPlacement): restrained micro-stagger on top of
 * the path's tail-to-head relay, coordinated mutual roll/yaw docking, and smooth compositional look offset. */
export const DIORAMA_TEXT_OFFSET_R = 0.85;
export const DIORAMA_TEXT_OFFSET_U = 0.95;
export const DIORAMA_TEXT_ROLL = 0.16;
export const DIORAMA_TEXT_YAW = 0.20;
export const DIORAMA_TEXT_LOOK = 0.45;
/** Shape lifecycle distances (world units from the camera): born out of the haze between FADE_IN_END ->
 * FADE_IN_START, and dissolved between DISSOLVE_START -> DISSOLVE_END as the camera closes in, so a
 * near pass never shows a mesh clipping through the lens. */
export const DIORAMA_SHAPE_FADE_IN_START = 28;
export const DIORAMA_SHAPE_FADE_IN_END = 42;
export const DIORAMA_SHAPE_DISSOLVE_START = 5.8;
export const DIORAMA_SHAPE_DISSOLVE_END = 3.4;
/** Base spatial expansion multiplier for point-cloud geometric formations (~1.5x looser nebula scale). */
export const DIORAMA_GEOMETRY_SPATIAL_SCALE = 1.5;

const DEG_TO_RAD = Math.PI / 180;
const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export interface DioramaVec {
    x: number;
    y: number;
    z: number;
}
/** Kept as an alias so existing "waypoint" call sites read naturally - it is just a 3D point. */
export type DioramaWaypoint = DioramaVec;

const vsub = (a: DioramaVec, b: DioramaVec): DioramaVec => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const vcross = (a: DioramaVec, b: DioramaVec): DioramaVec => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
});
const vnorm = (a: DioramaVec): DioramaVec => {
    const len = Math.hypot(a.x, a.y, a.z) || 1;
    return { x: a.x / len, y: a.y / len, z: a.z / len };
};
const vadd = (a: DioramaVec, b: DioramaVec): DioramaVec => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

// Deterministic pseudo-random in [0, 1) so a line index always maps to the same value - seeking never
// re-randomizes the corridor, the shots or the formations.
export const seededUnit = (seed: number): number => {
    const x = Math.sin(seed * 12.9898) * 43758.5453;
    return x - Math.floor(x);
};

export const hashSeed = (seed: string | number | undefined): number => {
    if (typeof seed === 'number') return seed;
    if (!seed) return 1;
    let hash = 0;
    for (let i = 0; i < seed.length; i += 1) {
        hash = (hash * 31 + seed.charCodeAt(i)) % 100000;
    }
    return hash || 1;
};

/**
 * Unity-style critically-damped SmoothDamp for one scalar. Unlike plain exponential lerp (which is
 * fastest the instant the target moves and only ever decelerates - "snap then coast"), this carries
 * velocity and eases both in and out, so a stepped target (the read-head jumping to the next line) is
 * followed as a smooth accelerate-then-settle move with no kink. The caller owns the per-axis velocity.
 */
export const smoothDamp = (
    current: number,
    target: number,
    velocity: number,
    smoothTime: number,
    deltaSeconds: number
): { value: number; velocity: number } => {
    const t = Math.max(0.0001, smoothTime);
    const omega = 2 / t;
    const x = omega * deltaSeconds;
    const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const change = current - target;
    const temp = (velocity + omega * change) * deltaSeconds;
    const newVelocity = (velocity - omega * temp) * exp;
    const value = target + (change + temp) * exp;
    return { value, velocity: newVelocity };
};

/** World half-width visible at `distance` from a perspective camera (three.js `fov` is VERTICAL). */
export const frameHalfWidth = (distance: number, verticalFovDeg: number, aspect: number): number =>
    distance * Math.tan((verticalFovDeg * DEG_TO_RAD) / 2) * aspect;

// ─── Motion params: tuning + sub-modes -> one scale bundle ─────────────────────────────────────

export type DioramaSubMode = 'calm' | 'normal' | 'chaotic';

export interface DioramaMotionParams {
    /** Scales every shot's excursion (how far a move swings) and the read-head framing deviations. */
    moveScale: number;
    /** Absolute amplitude scalar for the faint idle drift. */
    driftScale: number;
    /** SmoothDamp time constant (seconds) for the camera follow - smaller is snappier. */
    smoothTime: number;
    /** Scales the GEOMETRY's audio reaction (glow/flow/surface pulse). Never applied to the camera. */
    audioLevel: number;
    /** Scales the per-line text placement variety (offsets/roll/yaw/look). */
    weaveScale: number;
    /** The theme's animation intensity resolved to a sub-mode: also biases WHICH cinematic shots get
     * chosen (calm -> gentle/composed, chaotic -> dynamic/varied), so the mode changes the character of
     * the move set, not just its speed and amplitude. */
    subMode: DioramaSubMode;
}

const DIORAMA_SUB_MODE_PRESETS = {
    normal: { move: 1, drift: 0.62, smooth: 0.42, audio: 1, weave: 1 },
    calm: { move: 0.6, drift: 0.4, smooth: 0.56, audio: 0.5, weave: 0.5 },
    chaotic: { move: 1.35, drift: 0.85, smooth: 0.33, audio: 1.35, weave: 1.35 },
} as const;

/**
 * Resolve tuning + theme into the motion scale bundle every diorama component consumes. The camera
 * STYLE always follows the theme's animationIntensity - the same single state the player panel's
 * intensity chip cycles and AI themes set - exactly like every other visualizer style. Sliders
 * (cameraSpeed / motionAmount / audioReactivity) multiply on top.
 */
export const resolveDioramaMotionParams = (
    tuning: DioramaTuning | undefined,
    themeIntensity?: Theme['animationIntensity']
): DioramaMotionParams => {
    const t = tuning ?? DEFAULT_DIORAMA_TUNING;
    const mode: DioramaSubMode = themeIntensity === 'calm' ? 'calm' : themeIntensity === 'chaotic' ? 'chaotic' : 'normal';
    const preset = DIORAMA_SUB_MODE_PRESETS[mode];
    const motion = clamp(t.motionAmount, 0.4, 1.6);
    const speed = clamp(t.cameraSpeed, 0.55, 1.85);
    const audio = clamp(t.audioReactivity, 0, 1.5);
    return {
        moveScale: preset.move * motion,
        driftScale: preset.drift * motion,
        smoothTime: preset.smooth / speed,
        audioLevel: preset.audio * audio,
        weaveScale: preset.weave * motion,
        subMode: mode,
    };
};

// ─── Winding path with per-line frames ─────────────────────────────────────────────────────────

export interface DioramaFrame {
    /** World position of the line's path anchor (text adds its placement offset on top). */
    position: DioramaVec;
    /** Unit travel direction (toward the next line). The camera trails along -forward; text faces it. */
    forward: DioramaVec;
    /** Unit right in the line's local frame (the text's reading direction). */
    right: DioramaVec;
    /** Unit up in the line's local frame. */
    up: DioramaVec;
}

const WORLD_UP: DioramaVec = { x: 0, y: 1, z: 0 };
const DEFAULT_FRAME: DioramaFrame = {
    position: { x: 0, y: 0, z: 0 },
    forward: { x: 0, y: 0, z: -1 },
    right: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 1, z: 0 },
};

const RTL_SCRIPT_RE = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;
const INTERLUDE_DOTS_RE = /^(\.{2,}|…+|\s)+$/;

/**
 * Pure, canvas-free estimate of a lyric line's fitted world half-width at hero distance and reading
 * direction (+1 LTR, -1 RTL). Drives tail-to-head staggered relay stepping so the start of line i+1
 * lands naturally near the end of line i instead of snapping back in a typewriter Z-zigzag.
 */
export const estimateDioramaLineRelayMetrics = (
    line: Line | undefined,
): { halfWidth: number; dirSign: 1 | -1 } => {
    const text = line?.fullText?.trim() ?? '';
    if (!text || INTERLUDE_DOTS_RE.test(text)) {
        return { halfWidth: 1.45, dirSign: 1 };
    }
    const dirSign: 1 | -1 = RTL_SCRIPT_RE.test(text) ? -1 : 1;
    let emSum = 0;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        if (code <= 0x20) emSum += 0.30;
        else if (code <= 0x024f) emSum += 0.55;
        else emSum += 1.0;
    }
    // LINE_FONT_SIZE = 0.62 -> halfWidth ~ emSum * 0.31, clamped to hero frame-fit ceiling (~2.08).
    return {
        halfWidth: clamp(emSum * 0.31, 0.82, 2.08),
        dirSign,
    };
};

/**
 * Build the whole corridor once for a song: each line gets a smooth, low-frequency viewing frame
 * (forward/right/up), while consecutive anchor positions step forward AND diagonally along the reading
 * flow (`stepR`, `stepU`) so the previous line's tail hands off directly near the next line's head
 * (staggered relay / hinged corner docking) without sharp Z-shaped return whips.
 */
export const buildDioramaPath = (
    count: number,
    seed?: string | number,
    lines?: readonly Line[],
): DioramaFrame[] => {
    const base = hashSeed(seed);
    const n = Math.max(count, 1);

    const frames: DioramaFrame[] = [];
    let pos: DioramaVec = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i += 1) {
        const yaw = DIORAMA_MAX_YAW * (
            Math.sin(i * 0.20 + base * 0.017) * 0.65
            + Math.sin(i * 0.085 + base * 0.041 + 1.3) * 0.35
        );
        const pitch = DIORAMA_MAX_PITCH * (
            Math.sin(i * 0.17 + base * 0.029 + 0.7) * 0.68
            + Math.sin(i * 0.075 + base * 0.053 + 2.1) * 0.32
        );
        const cp = Math.cos(pitch);
        const forward = vnorm({ x: Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp });
        const right = vnorm(vcross(forward, WORLD_UP));
        const up = vnorm(vcross(right, forward));

        frames.push({ position: { ...pos }, forward, right, up });

        const curM = estimateDioramaLineRelayMetrics(lines?.[i]);
        const nextM = estimateDioramaLineRelayMetrics(lines?.[i + 1]);
        // Modulate between closer 3D dihedral hinge corners (0.42) and flowing tail-to-head relays (0.72)
        const hingeWave = 0.5 + 0.5 * Math.sin(i * 1.15 + base * 0.023);
        const relayFactor = 0.42 + 0.30 * hingeWave;
        const stepR = curM.dirSign * (curM.halfWidth + nextM.halfWidth) * relayFactor;
        const stepU = (0.40 + 0.22 * seededUnit(base + i * 13 + 5))
            * Math.sin(i * 0.62 + base * 0.031);

        pos = {
            x: pos.x + forward.x * DIORAMA_FORWARD_STEP + right.x * stepR + up.x * stepU,
            y: pos.y + forward.y * DIORAMA_FORWARD_STEP + right.y * stepR + up.y * stepU,
            z: pos.z + forward.z * DIORAMA_FORWARD_STEP + right.z * stepR + up.z * stepU,
        };
    }
    return frames;
};

/** Safe frame lookup - clamps to range and falls back to a straight frame if the path is empty. */
export const getFrame = (frames: DioramaFrame[], index: number): DioramaFrame => {
    if (frames.length === 0) return DEFAULT_FRAME;
    const i = Math.min(Math.max(index, 0), frames.length - 1);
    return frames[i] ?? DEFAULT_FRAME;
};

/**
 * Rigidly move a freshly-built corridor to a new world origin. Pure translation - only the anchor
 * positions shift; the per-line forward/right/up directions are unchanged - so the corridor keeps its
 * exact winding shape and upright bases, just placed elsewhere in the world. The diorama transition
 * spawns each new song's corridor at a deliberate OFFSET from the current one (see dioramaTransition.ts)
 * so the two scenes coexist in one space and the camera physically flies the gap between them.
 */
export const translateFrames = (frames: DioramaFrame[], offset: DioramaVec): DioramaFrame[] =>
    frames.map((f) => ({ position: vadd(f.position, offset), forward: f.forward, right: f.right, up: f.up }));

/** Compose a local (right, up, depth) offset in a frame into a world point. Positive depth is ahead
 * along the path, away from the trailing camera and behind the text. */
export const composeLocal = (frame: DioramaFrame, right: number, up: number, depth: number): DioramaVec => ({
    x: frame.position.x + frame.right.x * right + frame.up.x * up + frame.forward.x * depth,
    y: frame.position.y + frame.right.y * right + frame.up.y * up + frame.forward.y * depth,
    z: frame.position.z + frame.right.z * right + frame.up.z * up + frame.forward.z * depth,
});

/**
 * Lateral truck offset (along the frame's right) so the camera follows the sung word along a line.
 * Short/medium lines that already fit comfortably inside the safe frame use only a gentle ~22% breathing
 * glide (avoiding full-width typewriter panning and snap-back), while long lines smoothly expand follow
 * range via tanh so the active word always stays framed with zero derivative kink.
 */
export const resolveReadHeadTruck = (
    wordProgress: number,
    trackWidth: number,
    visibleHalfWidth: number
): number => {
    if (trackWidth <= 0 || visibleHalfWidth <= 0) return 0;
    const halfTrack = trackWidth * 0.5;
    const wordOffset = (clamp01(wordProgress) - 0.5) * trackWidth;
    const gentleFollow = Math.min(halfTrack * 0.22, visibleHalfWidth * 0.16);
    const overflowFollow = Math.max(0, halfTrack - visibleHalfWidth * 0.68);
    const allowed = gentleFollow + overflowFollow;
    if (allowed <= 0.001) return 0;
    const followGain = overflowFollow > 0 ? 0.84 : 0.24;
    return allowed * Math.tanh((wordOffset * followGain) / allowed);
};

// ─── Free per-line text placement ──────────────────────────────────────────────────────────────

export interface DioramaTextPlacement {
    /** Offset off the path centerline, in the frame's right/up (world units). */
    offsetR: number;
    offsetU: number;
    /** Per-line extra scale on top of the frame-fit scale (0.82..1.28). */
    scale: number;
    /** In-plane roll tilt (radians) - staged typography, not a level teleprompter. */
    roll: number;
    /** Slight yaw so some lines face the camera a touch obliquely (perspective feel). */
    yaw: number;
    /** Compositional look offset: the camera aims this far to the side of the text, so the line sits
     * off-centre in frame (rule of thirds) with the formation filling the rest. */
    lookR: number;
}

/**
 * Staged relay & mutually-angled docking placement relative to each line's path frame:
 * - Alternating vertical stagger (`offsetU`) gives clean breathing room where line i's tail meets line i+1's head;
 * - Smoothly alternates between **3D Dihedral / Chevron Mutual Tilt Docking** (adjacent lines tilt toward
 *   their shared meeting corner in yaw & roll like a 3D folding screen) and **Oblique Stepping-Stone Relay**
 *   (tail reaches deeper along the corridor toward the next line's head while sloping smoothly into its height);
 * - Coherent phrase-level `lookR` eliminates abrupt horizontal camera-aim flips between lines.
 * `weave = 0` collapses cleanly to a centered, level, uniform layout.
 */
export const getDioramaTextPlacement = (
    lineIndex: number,
    seed: string | number | undefined,
    weave = 1,
    lines?: readonly Line[],
): DioramaTextPlacement => {
    const base = hashSeed(seed);
    const i = Math.max(lineIndex, 0);
    const { dirSign } = estimateDioramaLineRelayMetrics(lines?.[i]);
    const pairSign = i % 2 === 0 ? 1 : -1;

    const jitterR = (seededUnit(base + i * 11 + 2) - 0.5) * 0.24;
    const wanderR = Math.sin(i * 0.42 + base * 0.019) * 0.44 + jitterR;

    // Deliberate vertical stagger between even/odd docked neighbours so angled tails & heads never collide
    const staggerU = pairSign * (0.30 + 0.14 * seededUnit(base + i * 11 + 4));
    const phraseU = Math.sin(i * 0.31 + base * 0.027 + 0.9) * 0.48;
    const wanderU = staggerU + phraseU;

    const dockMode = Math.sin(i * 0.48 + base * 0.037);
    const yawMag = 0.46 + 0.48 * seededUnit(base + i * 11 + 7);
    const rollMag = 0.42 + 0.48 * seededUnit(base + i * 11 + 6);

    let yawUnit: number;
    let rollUnit: number;
    if (dockMode >= -0.1) {
        // Mutual Tilt Docking (相互倾斜对接): adjacent lines fold toward their shared meeting vertex
        // in 3D yaw (open-book / folding-screen hinge) and chevron arch/valley roll
        const archPolarity = Math.sin(Math.floor(i / 2) * 1.37 + base * 0.021) >= 0 ? 1 : -1;
        yawUnit = pairSign * dirSign * yawMag;
        rollUnit = pairSign * archPolarity * rollMag;
    } else {
        // Oblique Stepping-Stone Relay (错位顺接): tail angles deeper toward next line's head
        // while in-plane roll follows the corridor's vertical relay slope
        const slopeDir = Math.cos(i * 0.62 + base * 0.031) >= 0 ? 1 : -1;
        yawUnit = dirSign * yawMag * 0.88;
        rollUnit = dirSign * slopeDir * rollMag * 0.78;
    }

    const smoothLook = Math.sin(i * 0.36 + base * 0.043) * 0.78
        + (seededUnit(base + i * 11 + 8) - 0.5) * 0.22;

    return {
        offsetR: wanderR * DIORAMA_TEXT_OFFSET_R * weave,
        offsetU: wanderU * DIORAMA_TEXT_OFFSET_U * weave,
        scale: 0.86 + seededUnit(base + i * 11 + 5) * 0.34,
        roll: rollUnit * DIORAMA_TEXT_ROLL * weave,
        yaw: yawUnit * DIORAMA_TEXT_YAW * weave,
        lookR: smoothLook * DIORAMA_TEXT_LOOK * weave,
    };
};

// ─── Shot language: distinct cinematic moves ("运镜手法") ──────────────────────────────────────

export type DioramaShotKind =
    | 'pushIn'
    | 'pullBack'
    | 'orbit'
    | 'track'
    | 'crane'
    | 'hold'
    | 'swell'
    | 'spiral'
    | 'pendulum'
    | 'flyby'
    | 'arc'
    | 'float'
    | 'glide';

const SHOT_KINDS: DioramaShotKind[] = [
    'pushIn', 'pullBack', 'orbit', 'track', 'crane', 'hold', 'swell', 'spiral', 'pendulum', 'flyby',
    'arc', 'float', 'glide',
];

// Smoothstep 0..1 - eases a shot's arc in and out so even linear progress reads as a hand-operated move
// (accelerate off the mark, settle onto it) rather than a constant-velocity mechanical slide.
const easeInOut = (p: number): number => {
    const c = clamp01(p);
    return c * c * (3 - 2 * c);
};

type ShotWeights = Record<DioramaShotKind, number>;

const CHORUS_PART = /chorus|hook|refrain|drop/i;

// The left/right handedness of a line's shot (which side an orbit swings, a flyby passes, ...). Shared
// by resolveShotOffset AND buildFormation so the set-piece is built on the side the camera will use.
const getShotDir = (lineIndex: number, seed: string | number | undefined): 1 | -1 =>
    seededUnit(hashSeed(seed) + lineIndex * 7 + 3) < 0.5 ? -1 : 1;

// Longest / average sung-note duration on a line, from its word timings. A long held note wants a grand
// slow move (swell/spiral); a run of short staccato notes wants a snappy track/flyby. Zeros when no
// per-word timing exists so note features stay neutral.
const getLineNoteProfile = (line: Line | undefined): { maxNote: number; avgNote: number; noteCount: number } => {
    let maxNote = 0;
    let sum = 0;
    let noteCount = 0;
    for (const word of line?.words ?? []) {
        const d = word.endTime - word.startTime;
        if (d > 0) {
            maxNote = Math.max(maxNote, d);
            sum += d;
            noteCount += 1;
        }
    }
    return { maxNote, avgNote: noteCount > 0 ? sum / noteCount : 0, noteCount };
};

// Weight each archetype by the line's character so the KIND of move suits the moment. Never lets a
// weight hit zero, so every shot stays reachable - variety over rigid rules.
const computeShotWeights = (lineIndex: number, lines: Line[], subMode: DioramaSubMode = 'normal'): ShotWeights => {
    const line = lines[lineIndex];
    const prev = lineIndex > 0 ? lines[lineIndex - 1] : undefined;
    const wordCount = line?.words?.length ?? 0;
    const isChorus = !!line?.isChorus || CHORUS_PART.test(line?.songPart ?? '');
    const sectionStart =
        !!line && !!prev && (line.blockIndex !== prev.blockIndex || (line.songPart ?? '') !== (prev.songPart ?? ''));
    const { maxNote, avgNote, noteCount } = getLineNoteProfile(line);
    const hasLongNote = maxNote >= 1.3;
    const staccato = noteCount >= 4 && avgNote > 0 && avgNote <= 0.34;

    // Flatter base than before (rare shots raised) so no handful of archetypes dominates - combined with
    // the last-two anti-repetition below, every move gets meaningful screen time.
    const w: ShotWeights = {
        pushIn: 1, pullBack: 1, orbit: 1, track: 1, crane: 1, hold: 1, swell: 0.85,
        spiral: 0.9, pendulum: 1, flyby: 0.9, arc: 1, float: 0.9, glide: 1,
    };
    if (isChorus) {
        w.orbit += 2.4;
        w.pushIn += 1.8;
        w.spiral += 1.2;
        w.crane += 0.8;
        w.flyby += 0.6;
        w.arc += 1.0;
        w.glide += 0.6;
        w.hold -= 0.6;
        w.track -= 0.2;
    } else {
        w.track += 1.1;
        w.crane += 0.9;
        w.hold += 0.9;
        w.pendulum += 0.8;
        w.float += 0.8;
        w.glide += 0.6;
        w.arc += 0.4;
    }
    if (wordCount >= 8) {
        w.track += 1.6;
        w.pullBack += 1;
        w.orbit -= 0.4;
        w.pushIn -= 0.3;
    } else if (wordCount <= 3) {
        w.pushIn += 1.4;
        w.orbit += 0.9;
        w.hold += 0.5;
        w.track -= 0.8;
    }
    if (sectionStart) {
        w.pullBack += 2.2;
        w.crane += 1.4;
        w.glide += 1.0;
        w.pushIn -= 0.4;
    }
    if (hasLongNote) {
        w.swell += 2.4;
        w.spiral += 1.0;
        w.float += 1.2;
        w.pendulum += 0.6;
        w.orbit += 0.8;
        w.arc += 0.6;
        w.hold += 0.3;
        w.track -= 0.5;
    }
    if (staccato) {
        w.track += 1.4;
        w.flyby += 1.5;
        w.pushIn += 0.8;
        w.swell -= 1.6;
        w.hold -= 0.8;
        w.crane -= 0.4;
    }

    // Sub-mode character: calm favours composed, gentle, near-still moves and damps the big spatial
    // swings; chaotic favours dynamic, spatial, varied moves and suppresses stillness (its larger
    // amplitude/quicker follow come from the motion presets). Standard leaves the character untouched.
    if (subMode === 'calm') {
        w.hold += 1.4;
        w.float += 1.3;
        w.swell += 0.9;
        w.glide += 0.8;
        w.arc += 0.5;
        w.crane += 0.4;
        w.orbit *= 0.4;
        w.spiral *= 0.35;
        w.flyby *= 0.3;
        w.pendulum *= 0.5;
        w.pushIn *= 0.7;
    } else if (subMode === 'chaotic') {
        w.orbit += 1.3;
        w.spiral += 1.3;
        w.flyby += 1.2;
        w.pendulum += 1.0;
        w.pushIn += 0.8;
        w.arc += 0.6;
        w.crane += 0.4;
        w.hold *= 0.35;
        w.float *= 0.55;
        w.swell *= 0.7;
    }

    SHOT_KINDS.forEach((key) => {
        w[key] = Math.max(0.05, w[key]);
    });
    return w;
};

const weightedPickShot = (weights: ShotWeights, u: number): DioramaShotKind => {
    const total = SHOT_KINDS.reduce((sum, k) => sum + weights[k], 0);
    let acc = clamp01(u) * total;
    for (const k of SHOT_KINDS) {
        acc -= weights[k];
        if (acc <= 0) return k;
    }
    return 'hold';
};

const basePickShot = (
    lineIndex: number,
    lines: Line[],
    seed: string | number | undefined,
    subMode: DioramaSubMode = 'normal'
): DioramaShotKind => {
    if (!lines[lineIndex]) return 'hold';
    const u = seededUnit(hashSeed(seed) + lineIndex * 101 + 7);
    return weightedPickShot(computeShotWeights(lineIndex, lines, subMode), u);
};

// The shot archetype for a line: the weighted pick, but if it matches EITHER of the previous two lines'
// picks, bump to a different archetype - so the same few moves never cluster and the full vocabulary
// gets used. The dedupe only peeks at basePickShot(prev) - it never recurses into getDioramaShot - so it
// stays O(1). `subMode` (from the theme intensity) biases which archetypes the pick draws from.
export const getDioramaShot = (
    lineIndex: number,
    lines: Line[],
    seed?: string | number,
    subMode: DioramaSubMode = 'normal'
): DioramaShotKind => {
    const pick = basePickShot(lineIndex, lines, seed, subMode);
    const prev1 = lineIndex > 0 ? basePickShot(lineIndex - 1, lines, seed, subMode) : null;
    const prev2 = lineIndex > 1 ? basePickShot(lineIndex - 2, lines, seed, subMode) : null;
    if (pick === prev1 || pick === prev2) {
        const others = SHOT_KINDS.filter((k) => k !== pick && k !== prev1 && k !== prev2);
        const pool = others.length > 0 ? others : SHOT_KINDS.filter((k) => k !== pick);
        const alt = seededUnit(hashSeed(seed) + lineIndex * 53 + 19);
        return pool[Math.floor(clamp01(alt) * pool.length) % pool.length];
    }
    return pick;
};

export interface DioramaShotOffset {
    /** Camera offset along the frame's right / up (world scale). */
    right: number;
    up: number;
    /** How far the camera trails the read-head, along -forward (the hero framing distance, modulated). */
    back: number;
}

export interface DioramaShotContext {
    /** 0..1 time-progress through the line (0 at its start, 1 once fully sung / held in a gap). */
    progress: number;
    /** 0..1 sung-word reveal fraction - used by the tracking shot for its lateral lean. */
    wordProgress: number;
    hero: number;
    lift: number;
    seed?: string | number;
    lineIndex: number;
    /** Scales the move's excursion away from the neutral trailing pose (sub-modes / motion slider). */
    moveScale: number;
}

// Map a shot archetype + its progress to a camera offset in the line's LOCAL frame (right / up / back).
// The CameraRig composes it with the frame vectors, so a move like "orbit" swings through the path's
// actual local horizontal plane. The excursion away from the neutral trailing pose scales with
// moveScale, so sub-modes make the same shot language gentler or bolder without changing its grammar.
export const resolveShotOffset = (kind: DioramaShotKind, ctx: DioramaShotContext): DioramaShotOffset => {
    const { hero, lift, seed, lineIndex } = ctx;
    const e = easeInOut(ctx.progress);
    const dir = getShotDir(lineIndex, seed);

    let right = 0;
    let up = lift;
    let back = hero;

    switch (kind) {
        case 'pushIn':
            // Close the distance over the line so the text grows and fills the frame - intimacy / climax.
            back = hero * (1.5 - 0.8 * e);
            up = lift * (1.2 - 0.5 * e) + 0.15;
            break;
        case 'pullBack':
            // Retreat and rise, opening the surrounding formation into view - a reveal / section breath.
            back = hero * (0.85 + 1.15 * e);
            up = lift + 1.7 * e;
            break;
        case 'orbit': {
            // Smooth forward-flowing 3D orbital arc (moderated lateral span eliminates line-switch snap-back)
            const flowDir = dir > 0 ? 1 : 0.65;
            const theta = flowDir * 0.34 * (2 * e - 1);
            right = hero * Math.sin(theta);
            back = hero * Math.cos(theta);
            up = lift + 0.4;
            break;
        }
        case 'track':
            // Gentle dolly tracking glide returning cleanly to 0 at both line ends
            right = dir * hero * 0.22 * Math.sin(Math.PI * clamp01(ctx.wordProgress));
            back = hero * 1.06;
            up = lift + 0.12;
            break;
        case 'crane': {
            // Boom vertically past the line (low-angle look-up, or high look-down) under the arch, aim
            // held on the line so the framing tilts through the move.
            const from = dir > 0 ? -1.5 : 2.4;
            const to = dir > 0 ? 2.4 : -1.4;
            up = from + (to - from) * e;
            back = hero * 1.05;
            break;
        }
        case 'swell': {
            // A long sustained note: a slow grand glide that blooms over the whole note
            const theta = 0.28 * Math.sin(Math.PI * e * 0.85) * (dir > 0 ? 1 : -0.5);
            right = hero * Math.sin(theta);
            back = hero * (1.0 + 0.35 * e);
            up = lift + 1.2 * e + 0.3;
            break;
        }
        case 'spiral': {
            // Rising corkscrew biased along forward relay flow to prevent reverse horizontal whips
            const theta = (dir > 0 ? 1 : 0.6) * 0.38 * (2 * e - 1);
            right = hero * Math.sin(theta) * 0.82;
            back = hero * (1.05 - 0.1 * e);
            up = lift - 0.8 + 2.4 * e;
            break;
        }
        case 'pendulum': {
            // Hanging cable-cam pass dipping gracefully at mid-line with restrained lateral swing
            right = (dir > 0 ? 1 : 0.6) * hero * 0.26 * (2 * e - 1);
            up = lift + 0.9 - 0.9 * Math.sin(Math.PI * e);
            back = hero * 1.02;
            break;
        }
        case 'flyby': {
            // Close forward-flowing pass across the line's face (avoids right-to-left reverse Z-whip)
            right = hero * (-0.34 + 0.72 * e) * (dir > 0 ? 1 : 0.65);
            back = hero * (0.80 + 0.12 * Math.sin(Math.PI * e));
            up = lift + 0.05;
            break;
        }
        case 'arc': {
            // Wide, graceful lateral arc returning smoothly to 0 at line end
            const theta = dir * 0.36 * Math.sin(Math.PI * e);
            right = hero * Math.sin(theta) * 1.15;
            back = hero * (1.05 + 0.12 * (1 - Math.cos(theta)));
            up = lift + 0.5 * Math.sin(Math.PI * e);
            break;
        }
        case 'float': {
            // A dreamy suspended bob: a slow lissajous of gentle vertical and lateral drift that barely
            // translates, so the line seems to hang weightless - for long, held, floating moments.
            right = dir * hero * 0.16 * Math.sin(e * Math.PI * 2);
            up = lift + 0.6 + 0.5 * Math.sin(e * Math.PI * 2 + 1.0);
            back = hero * (1.05 + 0.06 * Math.sin(e * Math.PI));
            break;
        }
        case 'glide': {
            // An elegant ascending diagonal: cranes up while easing a touch closer, a composed rising
            // drift that opens a section or lifts into a line.
            right = dir * hero * 0.22 * e;
            up = lift + 1.4 * e;
            back = hero * (1.15 - 0.25 * e);
            break;
        }
        case 'hold':
        default:
            // A near-locked shot - deliberate stillness for contrast (variety includes NOT moving).
            up = lift + 0.3 * Math.sin(ctx.progress * Math.PI);
            back = hero;
            break;
    }

    // Scale the excursion away from the neutral trailing pose (right 0 / up lift / back hero), so sub-
    // modes soften or amplify every move uniformly without breaking its framing. Keep a safe near-camera
    // floor (0.88x hero) so pushIn/flyby in chaotic mode never shove the active lyric into the face fade band.
    const m = ctx.moveScale;
    return {
        right: right * m,
        up: lift + (up - lift) * m,
        back: Math.max(hero * 0.88, hero + (back - hero) * m),
    };
};

/** How long a finished line is held before its shot starts resolving, and how long the resolve takes.
 *
 * 3s is not a taste number: `attachInterludes` fills every gap longer than 3s with an interlude line,
 * and the diorama holds the read-head through interludes instead of framing them. So a hold that
 * outlasts 3s is exactly a hold the lyric file itself calls a gap, and a shorter one cannot happen -
 * the next line is already on its way. Below the threshold this returns exactly 1, so ordinary
 * line-to-line playback is untouched to the pixel. */
const HOLD_SETTLE_DELAY = 3;
const HOLD_SETTLE_EASE = 5;

/**
 * How much of a line's READING COMPOSITION still applies, `secondsHeld` after its reading window
 * closed. 1 through the line and through any normal gap, easing to 0 once the camera has been parked
 * on a finished line longer than the shot language has anything to say.
 *
 * The composition is three things that all point the same way: the shot's excursion away from the
 * neutral trailing pose, the truck that follows the sung word out to the END of the line, and the
 * rule-of-thirds look offset that deliberately pushes the line off-centre. Each is right while the
 * line is live - the camera is moving and the next line is seconds away. Held through an instrumental
 * they stop being composition: `progress` is pinned at 1, so the shot freezes at its most extreme
 * pose and the two lateral offsets park the lyric hard against the edge of frame with nothing moving
 * to justify it. Measured over the shot language at default settings, 21.7% of held frames have an
 * end of the current line off screen, against 3.3% mid-line; releasing all three takes it to 0%
 * (test/manual/diorama_hold_framing.mts).
 */
export const resolveHoldSettle = (secondsHeld: number): number => {
    const t = clamp01((secondsHeld - HOLD_SETTLE_DELAY) / HOLD_SETTLE_EASE);
    return 1 - t * t * (3 - 2 * t);
};

export interface DioramaCameraDrift {
    swayX: number;
    swayY: number;
    lift: number;
    dist: number;
}

/**
 * Faint continuous idle drift added on top of the shot as a hand-held breath, driven by slow layered
 * sines so even a locked shot is alive. Composed in the line's local frame by the CameraRig. `scale` is
 * the absolute drift amplitude (params.driftScale); the seed offsets the phases per song.
 */
export const resolveCameraDrift = (time: number, seed: string | number | undefined, scale: number): DioramaCameraDrift => {
    const ph = hashSeed(seed) * 0.017;
    return {
        swayX: (Math.sin(time * 0.11 + ph) * 0.6 + Math.sin(time * 0.047 + ph * 1.7) * 0.4) * DIORAMA_SWAY_AMP * scale,
        swayY: Math.sin(time * 0.09 + ph * 0.7) * DIORAMA_SWAY_AMP * 0.5 * scale,
        lift: (Math.sin(time * 0.13 + ph * 1.3) * 0.6 + Math.sin(time * 0.061 + ph * 2.1) * 0.4) * DIORAMA_LIFT_AMP * scale,
        dist: Math.sin(time * 0.05 + ph * 1.1) * DIORAMA_DIST_AMP * scale,
    };
};

// ─── Procedural geometry ───────────────────────────────────────────────────────────────────────

export interface DioramaShapePlacement {
    kind: 'box' | 'sphere' | 'cone' | 'torus';
    position: DioramaVec;
    scale: number;
    /** Vertical stretch (Y scale multiplier) - pillars/rods are stretched boxes, not cubes. */
    stretchY: number;
    /** Upright pieces stay vertical and only slowly yaw (architecture); non-upright ones tumble slowly. */
    upright: boolean;
    spinSpeed: number;
    colorSlot: 0 | 1;
    /** Parallax layer: 'near' shapes read as foreground the camera sweeps past, 'far' as deep backdrop. */
    layer: 'near' | 'far';
}

export const DIORAMA_PARTICLE_AUDIO_SCALE_MAX = 1.08;

// Local-space spec a formation is designed in (right/up/depth relative to the line's frame + text
// offset), so overlap separation and the text clearance belt can run in one consistent space before
// composing to world.
interface FormationSpec {
    kind: DioramaShapePlacement['kind'];
    r: number;
    u: number;
    d: number;
    scale: number;
    stretchY: number;
    upright: boolean;
    colorSlot?: 0 | 1;
}

const getSpecClearanceRadius = (spec: FormationSpec): number => {
    const familyRadius = spec.kind === 'box'
        ? 0.5
        : spec.kind === 'sphere'
            ? 0.74
            : spec.kind === 'cone'
                ? 0.68
                : 0.9;
    return spec.scale * Math.max(familyRadius, spec.stretchY * 0.55);
};

// Push apart any two pieces closer than their visual footprints, then re-clamp depth behind the text
// plane. The old scale-only radius underestimated torus/ribbon silhouettes and created nested highlights.
const separateSpecs = (specs: FormationSpec[]): void => {
    for (let iter = 0; iter < 6; iter += 1) {
        for (let a = 0; a < specs.length; a += 1) {
            for (let b = a + 1; b < specs.length; b += 1) {
                const A = specs[a];
                const B = specs[b];
                const minDist = (getSpecClearanceRadius(A) + getSpecClearanceRadius(B)) * 1.3;
                let dr = B.r - A.r;
                let du = B.u - A.u;
                let dd = B.d - A.d;
                let dist = Math.hypot(dr, du, dd);
                if (dist >= minDist) continue;
                if (dist < 0.001) {
                    dr = 1;
                    du = 0.5;
                    dd = 0.25;
                    dist = Math.hypot(dr, du, dd);
                }
                const push = (minDist - dist) / 2 / dist;
                A.r -= dr * push;
                A.u -= du * push;
                A.d -= dd * push;
                B.r += dr * push;
                B.u += du * push;
                B.d += dd * push;
            }
        }
    }
    specs.forEach((s) => {
        s.d = Math.max(s.d, 1);
    });
};

// Keep a lateral clearance belt around the text row: any piece sitting at text height is pushed out
// past the longest line's half-width, so even a full-width line never visually collides with a pillar.
// Sized for the worst case: frame-fraction fit x the max per-line staging scale (~1.28) ~= 4.5 half
// width, plus margin - long lyrics stay readable instead of poking into gate pillars/colonnades.
const TEXT_CLEAR_LATERAL = 5.2;
const TEXT_CLEAR_VERTICAL = 1.4;
const enforceTextClearance = (specs: FormationSpec[]): void => {
    specs.forEach((s, i) => {
        const radius = getSpecClearanceRadius(s) * DIORAMA_PARTICLE_AUDIO_SCALE_MAX;
        if (
            Math.abs(s.u) - radius < TEXT_CLEAR_VERTICAL
            && Math.abs(s.r) - radius < TEXT_CLEAR_LATERAL
        ) {
            const side = s.r === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(s.r);
            s.r = side * (TEXT_CLEAR_LATERAL + radius + 0.35);
        }
    });
};

// Keep the complete cloud footprint outside the camera/lyric rail, not only its anchor point.
const enforceRailClearance = (specs: FormationSpec[]): void => {
    specs.forEach((s, i) => {
        const radius = getSpecClearanceRadius(s) * DIORAMA_PARTICLE_AUDIO_SCALE_MAX;
        const minimum = 2.8 + radius;
        const distance = Math.hypot(s.r, s.u);
        if (distance >= minimum) return;
        const fallbackAngle = (i % 2 === 0 ? 1 : -1) * Math.PI * 0.16;
        const directionR = distance > 0.001 ? s.r / distance : Math.cos(fallbackAngle);
        const directionU = distance > 0.001 ? s.u / distance : Math.sin(fallbackAngle);
        s.r = directionR * minimum;
        s.u = directionU * minimum;
    });
};

const FORMATION_TEMPLATE_COUNT = 20;

// Each shot prefers a distinct subset of organic templates, while per-line seeding cycles & varies them
// so consecutive lines never repeat rigid twin fenceposts.
const SHOT_TEMPLATE_POOLS: Record<DioramaShotKind, readonly number[]> = {
    orbit: [0, 5, 7, 18, 19],
    pushIn: [1, 13, 16, 10, 4],
    track: [2, 12, 14, 17, 1],
    crane: [4, 8, 9, 12, 6],
    swell: [9, 13, 15, 7, 19],
    spiral: [5, 10, 17, 0, 18],
    pendulum: [8, 4, 2, 11, 17],
    flyby: [14, 2, 11, 1, 13],
    pullBack: [15, 19, 7, 3, 16],
    arc: [11, 0, 6, 17, 18],
    float: [3, 6, 19, 15, 0],
    glide: [12, 14, 10, 17, 3],
    hold: [6, 7, 18, 3, 16],
};

/**
 * Grow a procedural geometric formation for a line from 20 varied organic spatial templates (asymmetric
 * canyons, diagonal cascades, floating archipelagos, spirals, hanging chandeliers, twin nebulae, vortex
 * funnels, meteor streaks, celestial orreries, etc.) instead of rigid mirrored corridors. Applies seeded
 * per-piece jitter, lateral chirality, overlap separation, and rail/text clearance belts.
 */
export const buildFormation = (
    lineIndex: number,
    seed: string | number | undefined,
    shot: DioramaShotKind,
    frame: DioramaFrame,
    placement: DioramaTextPlacement,
    volumeScale = 1,
): DioramaShapePlacement[] => {
    const salt = hashSeed(seed) + lineIndex * 97;
    const rnd = (k: number): number => seededUnit(salt + k);
    const dir = getShotDir(lineIndex, seed);
    const flip = rnd(901) < 0.5 ? 1 : -1;
    const specs: FormationSpec[] = [];
    const safeVolumeScale = Math.min(1.6, Math.max(0.65, volumeScale)) * DIORAMA_GEOMETRY_SPATIAL_SCALE;
    const add = (
        kind: DioramaShapePlacement['kind'],
        r: number,
        u: number,
        d: number,
        scale: number,
        stretchY = 1,
        colorSlot?: 0 | 1,
    ): void => {
        const idx = specs.length;
        // Subtle organic jitter so even structured templates feel sculptural rather than grid-locked.
        const jr = (rnd(510 + idx * 7) - 0.5) * 0.95;
        const ju = (rnd(520 + idx * 7) - 0.5) * 0.72;
        const jd = (rnd(530 + idx * 7) - 0.5) * 1.15;
        const js = 0.86 + rnd(540 + idx * 7) * 0.30;
        specs.push({
            kind,
            r: r * flip + jr,
            u: u + ju,
            d: Math.max(1.1, d + jd),
            scale: scale * js * safeVolumeScale,
            stretchY,
            upright: stretchY > 1.2,
            colorSlot,
        });
    };

    // 70% choose from the shot's harmonic pool, 30% pull from the full 20-template catalogue for surprise.
    const pool = SHOT_TEMPLATE_POOLS[shot] ?? SHOT_TEMPLATE_POOLS.hold;
    const templateId = rnd(907) < 0.70
        ? pool[Math.floor(rnd(911) * pool.length) % pool.length]
        : Math.floor(rnd(919) * FORMATION_TEMPLATE_COUNT) % FORMATION_TEMPLATE_COUNT;

    switch (templateId) {
        case 0: {
            // 1. Asymmetric broken orbital ring: uneven angles, varied heights, one eccentric torus accent.
            const count = 6;
            const baseR = 5.4 + rnd(1) * 1.2;
            const startA = rnd(2) * Math.PI * 2;
            for (let j = 0; j < count; j += 1) {
                const a = startA + (j / count) * Math.PI * 2 + (rnd(10 + j) - 0.5) * 0.48;
                const rad = baseR + (rnd(20 + j) - 0.5) * 2.1;
                add(
                    j === 0 ? 'torus' : (j % 3 === 1 ? 'cone' : 'sphere'),
                    Math.cos(a) * rad,
                    Math.sin(a) * (rad * 0.62) + (rnd(30 + j) - 0.5) * 1.4,
                    1.4 + rnd(40 + j) * 7.8,
                    j === 0 ? 0.85 : 0.38 + rnd(50 + j) * 0.42,
                    1,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 1: {
            // 2. Staggered canyon monoliths: alternating depths & unequal heights (never mirrored twins).
            for (let j = 0; j < 5; j += 1) {
                const side = j % 2 === 0 ? -1 : 1;
                const lat = 5.2 + rnd(10 + j) * 3.2;
                const elev = (side > 0 ? 0.9 : -1.1) + (rnd(20 + j) - 0.5) * 2.2;
                add(
                    j === 4 ? 'torus' : 'box',
                    side * lat,
                    elev,
                    1.2 + j * 2.0 + rnd(30 + j) * 1.1,
                    0.46 + rnd(40 + j) * 0.34,
                    j === 4 ? 1 : 1.9 + rnd(50 + j) * 1.5,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 2: {
            // 3. Diagonal cascade: sweeping ribbon from high-left-near down to low-right-far.
            const count = 6;
            for (let j = 0; j < count; j += 1) {
                const t = j / (count - 1);
                const r = (-6.8 + t * 13.6) * dir;
                const u = 3.6 - t * 6.2 + Math.sin(t * Math.PI) * 1.1;
                const d = 1.4 + t * 8.6;
                const kind: DioramaShapePlacement['kind'] = j === 2 ? 'torus' : (j % 2 === 0 ? 'sphere' : 'cone');
                add(kind, r, u, d, 0.36 + (1 - Math.abs(t - 0.5)) * 0.44, kind === 'cone' ? 1.35 : 1, (j % 2) as 0 | 1);
            }
            break;
        }
        case 3: {
            // 4. Floating archipelago: organic scattered islands across wide radius & depth.
            const count = 7;
            for (let j = 0; j < count; j += 1) {
                const side = rnd(10 + j) < 0.52 ? -1 : 1;
                const r = side * (5.2 + rnd(20 + j) * 5.6);
                const u = (rnd(30 + j) - 0.48) * 6.8;
                const d = 1.4 + rnd(40 + j) * 9.2;
                const roll = rnd(50 + j);
                const kind: DioramaShapePlacement['kind'] = roll < 0.45 ? 'sphere' : roll < 0.72 ? 'cone' : roll < 0.88 ? 'box' : 'torus';
                add(kind, r, u, d, 0.34 + Math.pow(rnd(60 + j), 1.4) * 0.85, kind === 'box' ? 1.5 : 1, (j % 2) as 0 | 1);
            }
            break;
        }
        case 4: {
            // 5. Cathedral ribs: sweeping asymmetric overhead arches opening across depth.
            const count = 5;
            for (let j = 0; j < count; j += 1) {
                const frac = j / (count - 1);
                const a = Math.PI * (0.12 + 0.76 * frac) + (rnd(10 + j) - 0.5) * 0.14;
                const rad = 4.6 + frac * 2.2 + rnd(20 + j) * 0.8;
                add(
                    j % 2 === 0 ? 'box' : 'cone',
                    Math.cos(a) * rad,
                    Math.abs(Math.sin(a)) * (rad * 0.72) + 1.4,
                    1.5 + frac * 6.8,
                    0.44 + rnd(30 + j) * 0.28,
                    1.6 + rnd(40 + j) * 0.9,
                    (j % 2) as 0 | 1,
                );
            }
            add('sphere', -dir * (6.2 + rnd(5) * 1.4), -2.4, 5.2 + rnd(6) * 2.2, 0.78, 1, 1);
            break;
        }
        case 5: {
            // 6. Logarithmic spiral arm coiling around the corridor with depth drift.
            const count = 7;
            for (let j = 0; j < count; j += 1) {
                const frac = j / (count - 1);
                const a = dir * frac * Math.PI * 2.5 + rnd(1) * 1.8;
                const rad = 4.8 + frac * 3.8;
                add(
                    j === count - 1 ? 'torus' : 'sphere',
                    Math.cos(a) * rad,
                    -2.8 + frac * 5.8 + Math.sin(a) * 0.8,
                    1.2 + frac * 8.4,
                    0.32 + frac * 0.45,
                    1,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 6: {
            // 7. Poetic constellation dipper: sparse asymmetric nodes + one distant hero ring.
            const nodes: ReadonlyArray<[number, number, number, number]> = [
                [-6.4, 2.6, 2.2, 0.44],
                [-5.6, -1.8, 4.6, 0.52],
                [6.2, 3.2, 3.4, 0.40],
                [7.8, -0.6, 6.4, 0.62],
                [-8.2, 0.9, 8.8, 0.74],
            ];
            nodes.forEach(([r, u, d, sc], j) => {
                add(j === 3 ? 'cone' : 'sphere', r * dir, u, d, sc, 1, (j % 2) as 0 | 1);
            });
            add('torus', dir * 6.8, 2.2, 9.6, 1.15, 1, 0);
            break;
        }
        case 7: {
            // 8. Tilted Saturn monument: one grand distant ring + asymmetric satellite moonlets.
            const heroSide = dir;
            add('torus', heroSide * (6.6 + rnd(1) * 1.4), 1.6 + rnd(2) * 1.6, 7.6 + rnd(3) * 2.4, 1.28 + rnd(4) * 0.3, 1, 0);
            for (let j = 0; j < 4; j += 1) {
                const opp = j < 2 ? -heroSide : heroSide;
                add(
                    j === 0 ? 'cone' : 'sphere',
                    opp * (5.2 + rnd(10 + j) * 3.6),
                    -2.4 + j * 1.55 + (rnd(20 + j) - 0.5) * 1.2,
                    1.6 + j * 2.1,
                    0.34 + rnd(30 + j) * 0.34,
                    1,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 8: {
            // 9. Hanging chandelier: multi-tier suspended rods & cones at staggered depths overhead.
            const count = 6;
            for (let j = 0; j < count; j += 1) {
                const frac = j / (count - 1);
                const r = -6.2 + frac * 12.4 + (rnd(10 + j) - 0.5) * 1.6;
                const u = 3.1 + rnd(20 + j) * 2.0;
                const d = 1.6 + rnd(30 + j) * 7.4;
                add(j % 3 === 0 ? 'cone' : 'box', r, u, d, 0.34 + rnd(40 + j) * 0.22, 1.9 + rnd(50 + j) * 1.1, (j % 2) as 0 | 1);
            }
            break;
        }
        case 9: {
            // 10. Rising spire field: crystal spires erupting asymmetrically from below + high counterweight orb.
            for (let j = 0; j < 4; j += 1) {
                const side = j < 3 ? dir : -dir;
                add(
                    j % 2 === 0 ? 'cone' : 'box',
                    side * (5.4 + rnd(10 + j) * 3.2),
                    -3.2 + rnd(20 + j) * 1.5,
                    1.5 + j * 2.2,
                    0.48 + rnd(30 + j) * 0.30,
                    2.2 + rnd(40 + j) * 1.2,
                    (j % 2) as 0 | 1,
                );
            }
            add('sphere', -dir * (6.4 + rnd(7) * 1.8), 2.8 + rnd(8) * 1.2, 6.2 + rnd(9) * 2.4, 0.92, 1, 0);
            add('torus', dir * (7.2 + rnd(15) * 1.2), 2.4, 9.2, 0.98, 1, 1);
            break;
        }
        case 10: {
            // 11. Double-helix corridor: two counter-phased bead strands weaving deeply along the step.
            const pairs = 4;
            for (let j = 0; j < pairs; j += 1) {
                const frac = j / (pairs - 1);
                const a = frac * Math.PI * 1.8 * dir + rnd(1) * 1.4;
                const rad = 5.4 + frac * 2.0;
                const d = 1.4 + frac * 8.2;
                add('sphere', Math.cos(a) * rad, Math.sin(a) * 2.8, d, 0.38 + rnd(10 + j) * 0.22, 1, 0);
                add(j === 2 ? 'cone' : 'sphere', Math.cos(a + Math.PI) * (rad + 0.8), Math.sin(a + Math.PI) * 2.8, d + 0.9, 0.36 + rnd(20 + j) * 0.22, 1, 1);
            }
            break;
        }
        case 11: {
            // 12. Crescent bay: wide curved sweep hugging one flank + lone far counterweight ring.
            const count = 5;
            for (let j = 0; j < count; j += 1) {
                const frac = j / (count - 1);
                const a = (-0.65 + frac * 1.3) * Math.PI * 0.5;
                const rad = 5.8 + Math.sin(frac * Math.PI) * 2.4;
                add(
                    j === 2 ? 'torus' : 'sphere',
                    dir * (Math.cos(a) * rad + 1.2),
                    Math.sin(a) * 3.6,
                    1.6 + frac * 7.4,
                    0.40 + Math.sin(frac * Math.PI) * 0.38,
                    1,
                    (j % 2) as 0 | 1,
                );
            }
            add('box', -dir * (6.4 + rnd(3) * 1.8), -1.8 + rnd(4) * 3.4, 6.8 + rnd(5) * 2.2, 0.64, 2.1, 1);
            break;
        }
        case 12: {
            // 13. Terraced steps: ascending floating slabs stepping up and outward in depth.
            for (let j = 0; j < 5; j += 1) {
                const side = j % 3 === 0 ? -dir : dir;
                add(
                    j === 4 ? 'torus' : 'box',
                    side * (5.2 + j * 0.95),
                    -2.4 + j * 1.35,
                    1.4 + j * 2.1,
                    0.44 + j * 0.08,
                    j === 4 ? 1 : 1.45 + rnd(10 + j) * 0.7,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 13: {
            // 14. Vortex funnel: conical expansion opening outward along corridor depth.
            const count = 6;
            for (let j = 0; j < count; j += 1) {
                const frac = j / (count - 1);
                const a = j * 2.18 + rnd(1) * Math.PI * 2;
                const rad = 5.3 + frac * 4.4;
                const kind: DioramaShapePlacement['kind'] = j % 3 === 0 ? 'cone' : j % 3 === 1 ? 'sphere' : 'box';
                add(kind, Math.cos(a) * rad, Math.sin(a) * (rad * 0.56), 1.4 + frac * 8.8, 0.36 + frac * 0.42, kind === 'box' ? 1.6 : 1, (j % 2) as 0 | 1);
            }
            break;
        }
        case 14: {
            // 15. Meteor shower: slanted diagonal streaks grazing past at mixed elevations.
            const count = 6;
            for (let j = 0; j < count; j += 1) {
                const side = j % 2 === 0 ? dir : -dir;
                const frac = j / (count - 1);
                add(
                    j % 2 === 0 ? 'cone' : 'box',
                    side * (5.4 + frac * 3.6 + rnd(10 + j) * 1.2),
                    3.2 - frac * 5.4 + (rnd(20 + j) - 0.5) * 1.4,
                    1.2 + frac * 8.6,
                    0.34 + rnd(30 + j) * 0.24,
                    2.0 + rnd(40 + j) * 1.1,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 15: {
            // 16. Twin asymmetric nebula pockets: dense low cluster on one side, lofty sparse cluster far on the other.
            for (let j = 0; j < 3; j += 1) {
                add(
                    j === 0 ? 'cone' : 'sphere',
                    -dir * (5.5 + j * 1.1),
                    -2.6 + j * 0.9,
                    1.8 + j * 1.6,
                    0.46 + rnd(10 + j) * 0.30,
                    1,
                    0,
                );
            }
            add('torus', dir * (6.8 + rnd(2) * 1.4), 2.4 + rnd(3) * 1.1, 7.0 + rnd(4) * 2.2, 1.12, 1, 1);
            add('sphere', dir * (5.8 + rnd(5) * 1.6), 1.2, 5.2 + rnd(6) * 1.6, 0.54, 1, 0);
            add('sphere', dir * (8.4 + rnd(7) * 1.4), 3.4, 9.2, 0.62, 1, 1);
            break;
        }
        case 16: {
            // 17. Portal ruins: one tall monolith, mid-air fragments, and a tilted high ring.
            add('box', -dir * (5.8 + rnd(1) * 1.0), -0.4, 2.0 + rnd(2) * 1.4, 0.68, 3.2, 0);
            add('torus', dir * (6.4 + rnd(3) * 1.4), 2.6 + rnd(4) * 1.0, 5.8 + rnd(5) * 2.0, 1.08, 1, 1);
            for (let j = 0; j < 4; j += 1) {
                const side = j % 2 === 0 ? dir : -dir;
                add(
                    j % 2 === 0 ? 'box' : 'cone',
                    side * (5.4 + rnd(10 + j) * 3.8),
                    -2.2 + rnd(20 + j) * 4.8,
                    3.0 + j * 2.1,
                    0.34 + rnd(30 + j) * 0.28,
                    1.3 + rnd(40 + j) * 0.8,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 17: {
            // 18. Wave ribbon: sinusoidal 3D ribbon of mixed primitives weaving across depth.
            const count = 7;
            for (let j = 0; j < count; j += 1) {
                const frac = j / (count - 1);
                const side = Math.sin(frac * Math.PI * 1.6 + rnd(1) * 1.5) >= 0 ? 1 : -1;
                const r = side * (5.4 + Math.abs(Math.sin(frac * Math.PI * 1.6)) * 3.2);
                const u = Math.cos(frac * Math.PI * 2.0 + rnd(2) * 1.5) * 3.0;
                const d = 1.4 + frac * 9.2;
                const kind: DioramaShapePlacement['kind'] = j === 3 ? 'torus' : j % 2 === 0 ? 'sphere' : 'cone';
                add(kind, r, u, d, 0.38 + rnd(30 + j) * 0.34, 1, (j % 2) as 0 | 1);
            }
            break;
        }
        case 18: {
            // 19. Celestial orrery: large far tilted ring with orbiting moons at varied inclinations.
            add('torus', dir * (6.0 + rnd(1) * 1.6), -1.8 + rnd(2) * 3.6, 8.4 + rnd(3) * 2.0, 1.32, 1, 0);
            for (let j = 0; j < 5; j += 1) {
                const a = j * 1.26 + rnd(4) * Math.PI;
                const rad = 5.4 + (j % 3) * 1.4;
                add(
                    j === 1 ? 'cone' : 'sphere',
                    Math.cos(a) * rad,
                    Math.sin(a) * 3.2,
                    1.6 + j * 1.7,
                    0.32 + rnd(20 + j) * 0.30,
                    1,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
        case 19:
        default: {
            // 20. Deep-field scatter: dramatic scale contrast from tiny near beads to huge distant monuments.
            add('sphere', -dir * (7.2 + rnd(1) * 2.2), 2.4 + rnd(2) * 1.6, 9.2 + rnd(3) * 1.8, 1.32, 1, 0);
            add('torus', dir * (6.8 + rnd(4) * 2.0), -2.2 - rnd(5) * 1.2, 8.0 + rnd(6) * 2.0, 1.10, 1, 1);
            for (let j = 0; j < 5; j += 1) {
                const side = j % 2 === 0 ? dir : -dir;
                add(
                    j % 3 === 0 ? 'cone' : (j % 3 === 1 ? 'box' : 'sphere'),
                    side * (5.2 + rnd(10 + j) * 4.4),
                    (rnd(20 + j) - 0.5) * 6.2,
                    1.5 + rnd(30 + j) * 6.4,
                    0.30 + rnd(40 + j) * 0.28,
                    j % 3 === 1 ? 1.7 : 1,
                    (j % 2) as 0 | 1,
                );
            }
            break;
        }
    }

    enforceRailClearance(specs);
    enforceTextClearance(specs);
    separateSpecs(specs);
    enforceRailClearance(specs);
    enforceTextClearance(specs);

    return specs.map((s, j) => ({
        kind: s.kind,
        position: composeLocal(frame, placement.offsetR + s.r, placement.offsetU + s.u, s.d),
        scale: s.scale,
        stretchY: s.stretchY,
        upright: s.upright,
        spinSpeed: 0.03 + rnd(j * 13 + 5) * 0.09,
        colorSlot: s.colorSlot ?? (j % 2) as 0 | 1,
        layer: s.d > 4.6 ? 'far' : 'near',
    }));
};

/**
 * Distance-based lifecycle opacity for a shape: 0 beyond the far haze (so newly mounted formations are
 * BORN invisible and fade in as they approach - no pop-in), 1 through the mid-range, and dissolving
 * back to 0 as the camera closes within the dissolve radius (so a near pass melts the shape away
 * instead of clipping through it). Both ends are smoothstepped.
 */
export const resolveShapeLifeOpacity = (distanceToCamera: number): number => {
    const farT = clamp01(
        (DIORAMA_SHAPE_FADE_IN_END - distanceToCamera) / (DIORAMA_SHAPE_FADE_IN_END - DIORAMA_SHAPE_FADE_IN_START)
    );
    const nearT = clamp01(
        (distanceToCamera - DIORAMA_SHAPE_DISSOLVE_END) / (DIORAMA_SHAPE_DISSOLVE_START - DIORAMA_SHAPE_DISSOLVE_END)
    );
    const farS = farT * farT * (3 - 2 * farT);
    const nearS = nearT * nearT * (3 - 2 * nearT);
    return farS * nearS;
};
