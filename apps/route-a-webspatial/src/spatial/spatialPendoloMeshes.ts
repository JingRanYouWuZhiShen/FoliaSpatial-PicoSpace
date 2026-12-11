import * as THREE from 'three';
import type { PendoloGearDecorMode } from '../components/visualizer/pendolo/pendoloClockworkScene';

// src/spatial/spatialPendoloMeshes.ts
// VR 空间 3D 天文机械时计几何构建引擎：
// 将平面星盘/擒纵机械表盘重构为具备真实物理厚度（前后面轮廓线 + 半透金属侧壁 + 轴向齿棱 + 贯通轴芯 + 立体螺旋游丝 + 倾斜天球星环）
// 的多层级 Three.js 3D 网格，所有子部件合并为单 BufferGeometry（vec3 position + vec4线性 RGBA color），单部件 1 Draw Call。

export interface Vec2 {
    x: number;
    y: number;
}

export interface RgbaColor {
    r: number;
    g: number;
    b: number;
    a: number;
}

const MITER_LIMIT = 6.0;
const TAU = Math.PI * 2;

const _tmpColor = new THREE.Color();

/** 将 CSS 颜色字符串解析为 Three.js 线性色彩空间 RGB + Alpha（与 SRGBColorSpace 输出管线精确对齐） */
export const toLinearRgba = (cssColor: string, alpha: number): RgbaColor => {
    try {
        _tmpColor.set(cssColor || '#e2e8f0');
    } catch {
        _tmpColor.set('#e2e8f0');
    }
    return {
        r: _tmpColor.r,
        g: _tmpColor.g,
        b: _tmpColor.b,
        a: Math.max(0, Math.min(1, alpha)),
    };
};

export const scaleAlpha = (c: RgbaColor, factor: number): RgbaColor => ({
    r: c.r,
    g: c.g,
    b: c.b,
    a: Math.max(0, Math.min(1, c.a * factor)),
});

export interface SpatialPendoloPalette {
    decorFactor: number;
    /** 亮银/主题主线（主要齿轮前沿、指针主轴） */
    lineBright: RgbaColor;
    /** 标准机械轮廓线 */
    lineMedium: RgbaColor;
    /** 精细刻度/辅助星轨暗线 */
    lineSubtle: RgbaColor;
    /** 极淡天文构造线 */
    lineFaint: RgbaColor;
    /** 强调色高亮线（焦点轴箭头、主轮齿缘、五角星摆轮） */
    accentBright: RgbaColor;
    /** 强调色中等线 */
    accentMedium: RgbaColor;
    /** 强调色柔光填充 */
    accentFill: RgbaColor;
    /** 烟熏半透玻璃齿轮盘面填充 */
    plateFill: RgbaColor;
    /** 3D 挤压齿壁半透侧面 */
    wallFill: RgbaColor;
    /** 3D 挤压强调色齿壁侧面 */
    accentWallFill: RgbaColor;
    /** 宝石轴承核心与外环 */
    jewelStroke: RgbaColor;
    jewelFill: RgbaColor;
}

/**
 * 构建融合天文星盘银白精密线框质感与曲目主题色的 3D 时计调色板：
 * 保持参考图中冷冽通透的精密星盘图纸线条对比度，同时自然晕染曲目主色与强调色。
 */
export const buildSpatialPendoloPalette = (
    primaryColor: string,
    accentColor: string,
    decorMode: PendoloGearDecorMode,
): SpatialPendoloPalette => {
    const m = decorMode === 'full' ? 1.0 : decorMode === 'subtle' ? 0.78 : 0.35;

    const pCol = new THREE.Color('#eef2f8');
    const aCol = new THREE.Color('#dbeafe');
    try {
        const themeP = new THREE.Color(primaryColor || '#f8fafc');
        pCol.lerp(themeP, 0.32);
    } catch {
        // Keep silver-white fallback
    }
    try {
        const themeA = new THREE.Color(accentColor || '#7dd3fc');
        aCol.lerp(themeA, 0.62);
    } catch {
        // Keep cool ice-blue fallback
    }

    const mk = (col: THREE.Color, a: number): RgbaColor => ({
        r: col.r,
        g: col.g,
        b: col.b,
        a: Math.max(0, Math.min(1, a * m)),
    });

    return {
        decorFactor: m,
        lineBright: mk(pCol, 0.76),
        lineMedium: mk(pCol, 0.48),
        lineSubtle: mk(pCol, 0.26),
        lineFaint: mk(pCol, 0.13),
        accentBright: mk(aCol, 0.88),
        accentMedium: mk(aCol, 0.56),
        accentFill: mk(aCol, 0.14),
        plateFill: mk(pCol, 0.042),
        wallFill: mk(pCol, 0.14),
        accentWallFill: mk(aCol, 0.19),
        jewelStroke: mk(aCol, 0.82),
        jewelFill: mk(aCol, 0.32),
    };
};

/**
 * 3D 时计顶点缓冲构建器（支持任意 3D 平面丝带描边、挤压立体齿壁、带孔齿轮盘面三角化、轴芯圆柱与三维螺旋游丝）
 */
export class SpatialClockMeshBuilder {
    private positions: number[] = [];
    private colors: number[] = [];

    get isEmpty(): boolean {
        return this.positions.length === 0;
    }

    pushVertex(x: number, y: number, z: number, c: RgbaColor): void {
        this.positions.push(x, y, z);
        this.colors.push(c.r, c.g, c.b, c.a);
    }

    pushTri(
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number,
        c: RgbaColor,
    ): void {
        this.pushVertex(ax, ay, az, c);
        this.pushVertex(bx, by, bz, c);
        this.pushVertex(cx, cy, cz, c);
    }

    pushQuad(
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number,
        dx: number, dy: number, dz: number,
        cTop: RgbaColor,
        cBottom: RgbaColor = cTop,
    ): void {
        this.pushVertex(ax, ay, az, cTop);
        this.pushVertex(bx, by, bz, cBottom);
        this.pushVertex(cx, cy, cz, cTop);

        this.pushVertex(cx, cy, cz, cTop);
        this.pushVertex(bx, by, bz, cBottom);
        this.pushVertex(dx, dy, dz, cBottom);
    }

    /** 在指定 Z 平面追加线段丝带 */
    appendLineXY(
        x0: number, y0: number,
        x1: number, y1: number,
        z: number,
        width: number,
        color: RgbaColor,
    ): void {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy);
        if (len < 1e-6 || width <= 0) return;
        const hw = width * 0.5;
        const nx = (-dy / len) * hw;
        const ny = (dx / len) * hw;
        this.pushTri(x0 + nx, y0 + ny, z, x0 - nx, y0 - ny, z, x1 + nx, y1 + ny, z, color);
        this.pushTri(x0 - nx, y0 - ny, z, x1 - nx, y1 - ny, z, x1 + nx, y1 + ny, z, color);
    }

    /** 在 3D 空间连接两点（双正交十字丝带，任意视角均保持稳定线宽，规避 WebGL2 gl.LINES 1px 限制） */
    appendStrut3D(
        x0: number, y0: number, z0: number,
        x1: number, y1: number, z1: number,
        width: number,
        color: RgbaColor,
    ): void {
        const dx = x1 - x0;
        const dy = y1 - y0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dy, dz);
        if (len < 1e-6 || width <= 0) return;
        const dir = new THREE.Vector3(dx / len, dy / len, dz / len);
        const upA = Math.abs(dir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
        const n1 = new THREE.Vector3().crossVectors(dir, upA).normalize().multiplyScalar(width * 0.5);
        const n2 = new THREE.Vector3().crossVectors(dir, n1).normalize().multiplyScalar(width * 0.5);

        for (const n of [n1, n2]) {
            this.pushQuad(
                x0 + n.x, y0 + n.y, z0 + n.z,
                x0 - n.x, y0 - n.y, z0 - n.z,
                x1 + n.x, y1 + n.y, z1 + n.z,
                x1 - n.x, y1 - n.y, z1 - n.z,
                color,
            );
        }
    }

    /** 在指定 Z 平面绘制无重叠斜接（Miter / Bevel Join）多段线丝带，保证半透明线条交角处不出现双倍叠加亮点 */
    appendPolylineXY(
        points: readonly Vec2[],
        z: number,
        width: number,
        color: RgbaColor,
        closed = false,
    ): void {
        if (width <= 0) return;
        const pts: Vec2[] = [];
        for (let i = 0; i < points.length; i += 1) {
            const p = points[i];
            const prev = pts.length > 0 ? pts[pts.length - 1] : null;
            if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-6) {
                pts.push(p);
            }
        }
        if (closed && pts.length > 2) {
            const first = pts[0];
            const last = pts[pts.length - 1];
            if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-6) {
                pts.pop();
            }
        }
        const n = pts.length;
        if (n < 2) return;

        const hw = width * 0.5;
        const segCount = closed ? n : n - 1;
        const normals: Vec2[] = [];
        for (let i = 0; i < segCount; i += 1) {
            const a = pts[i];
            const b = pts[(i + 1) % n];
            const len = Math.hypot(b.x - a.x, b.y - a.y);
            normals.push({ x: -(b.y - a.y) / len, y: (b.x - a.x) / len });
        }

        const starts: Vec2[] = normals.map(nm => ({ x: nm.x * hw, y: nm.y * hw }));
        const ends: Vec2[] = normals.map(nm => ({ x: nm.x * hw, y: nm.y * hw }));
        const bevels: Array<{ pt: Vec2; from: Vec2; to: Vec2 }> = [];

        const joinCount = closed ? n : n - 2;
        for (let j = 0; j < joinCount; j += 1) {
            const incoming = closed ? (j + segCount - 1) % segCount : j;
            const outgoing = closed ? j : j + 1;
            const vertex = pts[closed ? j : j + 1];
            const n1 = normals[incoming];
            const n2 = normals[outgoing];
            const mx = n1.x + n2.x;
            const my = n1.y + n2.y;
            const mLen = Math.hypot(mx, my);
            const cosHalf = mLen * 0.5;
            if (mLen > 1e-6 && 1 / cosHalf <= MITER_LIMIT) {
                const scale = hw / cosHalf / mLen;
                const miter = { x: mx * scale, y: my * scale };
                ends[incoming] = miter;
                starts[outgoing] = miter;
            } else {
                const turn = n1.x * n2.y - n1.y * n2.x;
                const side = turn > 0 ? -1 : 1;
                bevels.push({
                    pt: vertex,
                    from: { x: n1.x * hw * side, y: n1.y * hw * side },
                    to: { x: n2.x * hw * side, y: n2.y * hw * side },
                });
            }
        }

        for (let i = 0; i < segCount; i += 1) {
            const p0 = pts[i];
            const p1 = pts[(i + 1) % n];
            const s0 = starts[i];
            const e0 = ends[i];
            this.pushTri(
                p0.x + s0.x, p0.y + s0.y, z,
                p0.x - s0.x, p0.y - s0.y, z,
                p1.x + e0.x, p1.y + e0.y, z,
                color,
            );
            this.pushTri(
                p0.x - s0.x, p0.y - s0.y, z,
                p1.x - e0.x, p1.y - e0.y, z,
                p1.x + e0.x, p1.y + e0.y, z,
                color,
            );
        }

        for (const bv of bevels) {
            this.pushTri(
                bv.pt.x, bv.pt.y, z,
                bv.pt.x + bv.from.x, bv.pt.y + bv.from.y, z,
                bv.pt.x + bv.to.x, bv.pt.y + bv.to.y, z,
                color,
            );
        }
    }

    /** 在任意旋转后的 3D 平面上绘制圆环丝带（用于倾斜天球星轨环） */
    appendTiltedCircle3D(
        radius: number,
        width: number,
        color: RgbaColor,
        tiltXRad: number,
        tiltYRad: number,
        segments = 128,
    ): void {
        if (radius <= 0 || width <= 0) return;
        const hw = width * 0.5;
        const inner = Math.max(0, radius - hw);
        const outer = radius + hw;
        const euler = new THREE.Euler(tiltXRad, tiltYRad, 0, 'XYZ');
        const quat = new THREE.Quaternion().setFromEuler(euler);
        const v = new THREE.Vector3();

        const rotPt = (r: number, a: number): [number, number, number] => {
            v.set(r * Math.cos(a), r * Math.sin(a), 0).applyQuaternion(quat);
            return [v.x, v.y, v.z];
        };

        for (let i = 0; i < segments; i += 1) {
            const a0 = (i * TAU) / segments;
            const a1 = ((i + 1) * TAU) / segments;
            const [ox0, oy0, oz0] = rotPt(outer, a0);
            const [ix0, iy0, iz0] = rotPt(inner, a0);
            const [ox1, oy1, oz1] = rotPt(outer, a1);
            const [ix1, iy1, iz1] = rotPt(inner, a1);
            this.pushQuad(ox0, oy0, oz0, ix0, iy0, iz0, ox1, oy1, oz1, ix1, iy1, iz1, color);
        }
    }

    /** 在指定 Z 平面绘制圆环或圆弧丝带 */
    appendArcXY(
        cx: number, cy: number,
        radius: number,
        startAngle: number,
        endAngle: number,
        z: number,
        width: number,
        color: RgbaColor,
        segments = 72,
    ): void {
        if (radius <= 0 || width <= 0) return;
        const span = endAngle - startAngle;
        if (Math.abs(span) < 1e-5) return;
        const hw = width * 0.5;
        const inner = Math.max(0, radius - hw);
        const outer = radius + hw;
        const steps = Math.max(4, Math.ceil((Math.abs(span) / TAU) * segments));
        for (let i = 0; i < steps; i += 1) {
            const a0 = startAngle + (span * i) / steps;
            const a1 = startAngle + (span * (i + 1)) / steps;
            const c0 = Math.cos(a0);
            const s0 = Math.sin(a0);
            const c1 = Math.cos(a1);
            const s1 = Math.sin(a1);
            this.pushQuad(
                cx + outer * c0, cy + outer * s0, z,
                cx + inner * c0, cy + inner * s0, z,
                cx + outer * c1, cy + outer * s1, z,
                cx + inner * c1, cy + inner * s1, z,
                color,
            );
        }
    }

    appendCircleXY(
        cx: number, cy: number,
        radius: number,
        z: number,
        width: number,
        color: RgbaColor,
        segments = 80,
    ): void {
        this.appendArcXY(cx, cy, radius, 0, TAU, z, width, color, segments);
    }

    /** 绘制虚线圆弧或虚线圆（如参考图中的本轮星轨虚线环与轨迹线） */
    appendDashedArcXY(
        cx: number, cy: number,
        radius: number,
        startAngle: number,
        endAngle: number,
        z: number,
        width: number,
        color: RgbaColor,
        dashCount: number,
        dutyCycle = 0.52,
    ): void {
        if (radius <= 0 || dashCount <= 0) return;
        const span = endAngle - startAngle;
        const step = span / dashCount;
        for (let i = 0; i < dashCount; i += 1) {
            const a0 = startAngle + i * step;
            const a1 = a0 + step * dutyCycle;
            this.appendArcXY(cx, cy, radius, a0, a1, z, width, color, Math.max(24, dashCount * 2));
        }
    }

    /** 绘制实心圆盘或扇形（如星点、半涂满月相圆盘） */
    appendFilledSectorXY(
        cx: number, cy: number,
        radius: number,
        startAngle: number,
        endAngle: number,
        z: number,
        color: RgbaColor,
        segments = 32,
    ): void {
        if (radius <= 0) return;
        const span = endAngle - startAngle;
        const steps = Math.max(3, Math.ceil((Math.abs(span) / TAU) * segments));
        for (let i = 0; i < steps; i += 1) {
            const a0 = startAngle + (span * i) / steps;
            const a1 = startAngle + (span * (i + 1)) / steps;
            this.pushTri(
                cx, cy, z,
                cx + radius * Math.cos(a0), cy + radius * Math.sin(a0), z,
                cx + radius * Math.cos(a1), cy + radius * Math.sin(a1), z,
                color,
            );
        }
    }

    /**
     * 3D 挤压闭合轮廓：同时生成前表面丝带、后表面暗丝带、前后连接半透立体侧壁与可选轴向齿棱线！
     * 歪头或环绕观看时呈现清晰的真实机械厚度。
     */
    appendExtrudedContour3D(
        points: readonly Vec2[],
        zCenter: number,
        thickness: number,
        strokeWidth: number,
        frontColor: RgbaColor,
        wallColor: RgbaColor,
        edgeStride = 0,
    ): void {
        const zFront = zCenter + thickness * 0.5;
        const zBack = zCenter - thickness * 0.5;
        const backColor = scaleAlpha(frontColor, 0.48);

        this.appendPolylineXY(points, zFront, strokeWidth, frontColor, true);
        if (thickness > 1e-4) {
            this.appendPolylineXY(points, zBack, strokeWidth * 0.85, backColor, true);
            const wallBack = scaleAlpha(wallColor, 0.55);
            const n = points.length;
            for (let i = 0; i < n; i += 1) {
                const p0 = points[i];
                const p1 = points[(i + 1) % n];
                this.pushQuad(
                    p0.x, p0.y, zFront,
                    p0.x, p0.y, zBack,
                    p1.x, p1.y, zFront,
                    p1.x, p1.y, zBack,
                    wallColor,
                    wallBack,
                );
                if (edgeStride > 0 && i % edgeStride === 0) {
                    this.appendStrut3D(
                        p0.x, p0.y, zFront,
                        p0.x, p0.y, zBack,
                        strokeWidth * 0.65,
                        scaleAlpha(frontColor, 0.42),
                    );
                }
            }
        }
    }

    /** 3D 挤压圆孔或圆环内壁（前圆环 + 后圆环 + 圆柱孔壁） */
    appendExtrudedCircle3D(
        cx: number, cy: number,
        radius: number,
        zCenter: number,
        thickness: number,
        strokeWidth: number,
        frontColor: RgbaColor,
        wallColor: RgbaColor,
        segments = 48,
    ): void {
        const zFront = zCenter + thickness * 0.5;
        const zBack = zCenter - thickness * 0.5;
        this.appendCircleXY(cx, cy, radius, zFront, strokeWidth, frontColor, segments);
        if (thickness > 1e-4) {
            this.appendCircleXY(cx, cy, radius, zBack, strokeWidth * 0.85, scaleAlpha(frontColor, 0.46), segments);
            const wallBack = scaleAlpha(wallColor, 0.55);
            for (let i = 0; i < segments; i += 1) {
                const a0 = (i * TAU) / segments;
                const a1 = ((i + 1) * TAU) / segments;
                const x0 = cx + radius * Math.cos(a0);
                const y0 = cy + radius * Math.sin(a0);
                const x1 = cx + radius * Math.cos(a1);
                const y1 = cy + radius * Math.sin(a1);
                this.pushQuad(x0, y0, zFront, x0, y0, zBack, x1, y1, zFront, x1, y1, zBack, wallColor, wallBack);
            }
        }
    }

    /** 使用 Three.js ShapeGeometry (Earcut) 三角化带任意镂空孔洞的半透明齿轮盘面 */
    appendShapePlateXY(
        outerPts: readonly Vec2[],
        holesPts: ReadonlyArray<readonly Vec2[]>,
        z: number,
        color: RgbaColor,
    ): void {
        if (outerPts.length < 3 || color.a <= 0.001) return;
        const shape = new THREE.Shape(outerPts.map(p => new THREE.Vector2(p.x, p.y)));
        for (const hole of holesPts) {
            if (hole.length >= 3) {
                const path = new THREE.Path(hole.map(p => new THREE.Vector2(p.x, p.y)));
                shape.holes.push(path);
            }
        }
        const geom = new THREE.ShapeGeometry(shape);
        const pos = geom.getAttribute('position');
        const idx = geom.getIndex();
        if (idx) {
            for (let i = 0; i < idx.count; i += 3) {
                const ia = idx.getX(i);
                const ib = idx.getX(i + 1);
                const ic = idx.getX(i + 2);
                this.pushTri(
                    pos.getX(ia), pos.getY(ia), z,
                    pos.getX(ib), pos.getY(ib), z,
                    pos.getX(ic), pos.getY(ic), z,
                    color,
                );
            }
        } else {
            for (let i = 0; i < pos.count; i += 3) {
                this.pushTri(
                    pos.getX(i), pos.getY(i), z,
                    pos.getX(i + 1), pos.getY(i + 1), z,
                    pos.getX(i + 2), pos.getY(i + 2), z,
                    color,
                );
            }
        }
        geom.dispose();
    }

    /** 3D 贯通机械轴芯与红宝石/冰晶轴承圈（连接多层悬空齿轮与底盘） */
    appendAxleAndJewel3D(
        cx: number, cy: number,
        zBottom: number,
        zTop: number,
        jewelRadius: number,
        palette: SpatialPendoloPalette,
        strokeBase: number,
    ): void {
        const pinR = jewelRadius * 0.36;
        const segs = 12;
        for (let i = 0; i < segs; i += 1) {
            const a0 = (i * TAU) / segs;
            const a1 = ((i + 1) * TAU) / segs;
            this.pushQuad(
                cx + pinR * Math.cos(a0), cy + pinR * Math.sin(a0), zTop,
                cx + pinR * Math.cos(a0), cy + pinR * Math.sin(a0), zBottom,
                cx + pinR * Math.cos(a1), cy + pinR * Math.sin(a1), zTop,
                cx + pinR * Math.cos(a1), cy + pinR * Math.sin(a1), zBottom,
                palette.wallFill,
                scaleAlpha(palette.wallFill, 0.4),
            );
        }
        this.appendFilledSectorXY(cx, cy, jewelRadius * 0.62, 0, TAU, zTop + 0.001, palette.jewelFill, 20);
        this.appendCircleXY(cx, cy, jewelRadius, zTop + 0.0015, strokeBase * 0.85, palette.jewelStroke, 28);
        this.appendCircleXY(cx, cy, jewelRadius * 0.48, zTop + 0.002, strokeBase * 0.65, palette.lineBright, 20);
    }

    /** 绘制指向给定角度的雕塑感箭头（参考图中三根星盘长指针末端箭头） */
    appendArrowHeadXY(
        tipX: number, tipY: number,
        angleRad: number,
        length: number,
        halfWidth: number,
        z: number,
        color: RgbaColor,
    ): void {
        const cos = Math.cos(angleRad);
        const sin = Math.sin(angleRad);
        const bx = tipX - cos * length;
        const by = tipY - sin * length;
        const nx = -sin * halfWidth;
        const ny = cos * halfWidth;
        const notchX = tipX - cos * (length * 0.76);
        const notchY = tipY - sin * (length * 0.76);
        this.pushTri(tipX, tipY, z, bx + nx, by + ny, z, notchX, notchY, z, color);
        this.pushTri(tipX, tipY, z, notchX, notchY, z, bx - nx, by - ny, z, color);
    }

    toBufferGeometry(): THREE.BufferGeometry {
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
        geom.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 4));
        geom.computeBoundingSphere();
        return geom;
    }
}

// ============================================================================
// 齿形与镂空轮廓数学生成器（兼顾经典梯形棘轮齿与参考图左侧精密渐开线细密齿）
// ============================================================================

export const circlePoints = (cx: number, cy: number, radius: number, segments = 32): Vec2[] => {
    const pts: Vec2[] = [];
    for (let i = 0; i < segments; i += 1) {
        const a = (i * TAU) / segments;
        pts.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
    }
    return pts;
};

/** 经典梯形天文钟棘轮齿轮廓（外圈 36 齿主轮、中心 12 齿太阳轮、顶部 20 齿星轮、右下 24 齿传动轮） */
export const trapezoidalGearPoints = (
    outerRadius: number,
    teethCount: number,
    toothDepth: number,
): Vec2[] => {
    const innerR = outerRadius - toothDepth;
    const step = TAU / teethCount;
    const pts: Vec2[] = [];
    for (let i = 0; i < teethCount; i += 1) {
        const base = i * step;
        const angles = [
            base - step * 0.23,
            base - step * 0.125,
            base + step * 0.125,
            base + step * 0.23,
        ];
        const radii = [innerR, outerRadius, outerRadius, innerR];
        for (let k = 0; k < 4; k += 1) {
            pts.push({
                x: radii[k] * Math.cos(angles[k]),
                y: radii[k] * Math.sin(angles[k]),
            });
        }
    }
    return pts;
};

/** 精密细齿渐开线轮廓（参考图左侧 9 点钟大三辐轮、同轴内齿圈、10:30 四辐轮、7:30 六辐轮） */
export const fineInvoluteGearPoints = (
    outerRadius: number,
    teethCount: number,
    toothDepth: number,
): Vec2[] => {
    const rootR = outerRadius - toothDepth;
    const pitchR = outerRadius - toothDepth * 0.42;
    const step = TAU / teethCount;
    const pts: Vec2[] = [];
    for (let i = 0; i < teethCount; i += 1) {
        const base = i * step;
        const profile: Array<[number, number]> = [
            [base - step * 0.34, rootR],
            [base - step * 0.19, pitchR],
            [base - step * 0.075, outerRadius],
            [base + step * 0.075, outerRadius],
            [base + step * 0.19, pitchR],
            [base + step * 0.34, rootR],
        ];
        for (const [ang, rad] of profile) {
            pts.push({ x: rad * Math.cos(ang), y: rad * Math.sin(ang) });
        }
    }
    return pts;
};

/** 生成辐条之间的扇形镂空窗口（用于 Y 型三辐大轮、四辐十字轮、六辐轮的真实镂空盘面与 3D 孔壁） */
export const buildSectorWindowPoints = (
    innerR: number,
    outerR: number,
    startAngle: number,
    endAngle: number,
    arcSteps = 16,
): Vec2[] => {
    const pts: Vec2[] = [];
    for (let i = 0; i <= arcSteps; i += 1) {
        const a = startAngle + ((endAngle - startAngle) * i) / arcSteps;
        pts.push({ x: outerR * Math.cos(a), y: outerR * Math.sin(a) });
    }
    for (let i = arcSteps; i >= 0; i -= 1) {
        const a = startAngle + ((endAngle - startAngle) * i) / arcSteps;
        pts.push({ x: innerR * Math.cos(a), y: innerR * Math.sin(a) });
    }
    return pts;
};

/** 五角星轮廓点（顶部 12:30 星形摆轮核心徽章，+Y 朝上正立） */
export const buildFivePointStarPoints = (outerR: number, innerR: number): Vec2[] => {
    const pts: Vec2[] = [];
    for (let i = 0; i < 10; i += 1) {
        const a = Math.PI * 0.5 + (i * Math.PI) / 5;
        const r = i % 2 === 0 ? outerR : innerR;
        pts.push({ x: r * Math.cos(a), y: r * Math.sin(a) });
    }
    return pts;
};

// ============================================================================
// 空间 3D 天文时计全套子组件网格装配清单
// ============================================================================

export interface SpatialPendoloAnchors {
    R: number;
    lyricRingR: number;
    starBalance: Vec2 & { r: number; z: number };
    leftGreat: Vec2 & { r: number; innerR: number; z: number; innerZ: number };
    upperLeft: Vec2 & { r: number; z: number };
    lowerLeft: Vec2 & { r: number; z: number };
    transHoled: Vec2 & { r: number; z: number };
    idlerGear: Vec2 & { r: number; z: number };
    secondGear: Vec2 & { r: number; z: number };
    rightPlanet: Vec2 & { r: number; z: number };
}

export const resolveSpatialPendoloAnchors = (
    R: number,
    lyricRingR: number,
    depthMul: number,
): SpatialPendoloAnchors => {
    const d = Math.max(0.45, depthMul);
    return {
        R,
        lyricRingR,
        // 顶部 ~12:25 五角星摆轮（高浮于上层桥板）
        starBalance: { x: R * 0.15, y: R * 0.75, r: R * 0.285, z: 0.128 * d },
        // 左侧 9:00 Y 型三辐细齿复合大轮 + 同轴上层细齿轮
        leftGreat: {
            x: -R * 0.555,
            y: -R * 0.01,
            r: R * 0.388,
            innerR: R * 0.195,
            z: 0.022 * d,
            innerZ: 0.068 * d,
        },
        // 左上 ~10:30 四辐细齿轮
        upperLeft: { x: -R * 0.265, y: R * 0.385, r: R * 0.212, z: 0.052 * d },
        // 左下 ~7:30 六辐细齿轮
        lowerLeft: { x: -R * 0.315, y: -R * 0.455, r: R * 0.232, z: 0.046 * d },
        // 右下 ~5:00 五孔大传动轮
        transHoled: { x: R * 0.265, y: -R * 0.76, r: R * 0.345, z: 0.084 * d },
        // 右下 ~4:40 过桥小轮
        idlerGear: { x: R * 0.535, y: -R * 0.615, r: R * 0.118, z: 0.106 * d },
        // 右下 ~4:25 秒针擒纵双层轮
        secondGear: { x: R * 0.648, y: -R * 0.562, r: R * 0.162, z: 0.126 * d },
        // 右侧 ~3:00 精细行星辅轮
        rightPlanet: { x: R * 0.465, y: -R * 0.025, r: R * 0.158, z: -0.018 * d },
    };
};

export interface SpatialPendoloGeometrySet {
    anchors: SpatialPendoloAnchors;
    /** L0: 外层天球 60 刻度大星环 + 悬浮天体星标 */
    celestialOuterGeom: THREE.BufferGeometry;
    /** L0-Gimbal A: 独立三维进动浑天仪外子午环 */
    armillaryRingAGeom: THREE.BufferGeometry;
    /** L0-Gimbal B: 独立三维进动浑天仪内黄道环 */
    armillaryRingBGeom: THREE.BufferGeometry;
    /** L1: 主 36 齿 3D 挤压外框棘轮与 6 辐内骨架 */
    mainEscWheelGeom: THREE.BufferGeometry;
    /** L2: 180 细刻度章环 + 12 立体浮凸矩形时标块 + 右半盘星轨辅圈与底盘轴线 */
    chapterAndBaseGeom: THREE.BufferGeometry;
    /** L3a: 中心 12 齿 3D 太阳轮枢纽 */
    centralSunGeom: THREE.BufferGeometry;
    /** L3b: 9 点钟 64 细齿 Y 型三辐镂空大轮 */
    leftGreatWheelGeom: THREE.BufferGeometry;
    /** L3c: 9 点钟同轴上层双圈细齿轮 */
    leftCompoundPinionGeom: THREE.BufferGeometry;
    /** L3d: 10:30 四辐 38 细齿过渡轮 */
    upperLeftWheelGeom: THREE.BufferGeometry;
    /** L3e: 7:30 六辐 42 细齿过渡轮 */
    lowerLeftWheelGeom: THREE.BufferGeometry;
    /** L3f: 3 点钟 14 齿幽灵辅轮 */
    rightPlanetWheelGeom: THREE.BufferGeometry;
    /** L4a: 12:30 顶部 20 齿摆轮外框 */
    starBalanceWheelGeom: THREE.BufferGeometry;
    /** L4b: 12:30 顶部 3D 锥形螺旋游丝 */
    hairspring3DGeom: THREE.BufferGeometry;
    /** L4c: 12:30 顶部中心 3D 立体五角星徽章 */
    starEmblem3DGeom: THREE.BufferGeometry;
    /** L4d: 5:00 五圆孔镂空 24 齿传动轮 */
    transHoledWheelGeom: THREE.BufferGeometry;
    /** L4e: 4:40 12 齿过桥惰轮 */
    idlerWheelGeom: THREE.BufferGeometry;
    /** L4f: 4:25 15 齿秒针擒纵外轮 */
    secondWheelGeom: THREE.BufferGeometry;
    /** L4g: 4:25 秒针反向四孔内辐轮 */
    secondSpokeGeom: THREE.BufferGeometry;
    /** L5a: 水平春分/秋分焦点长轴（右指焦点歌词箭头 + 左指月相圆盘与双箭头弯弧星轨） */
    equinoxFocalAxisGeom: THREE.BufferGeometry;
    /** L5b: 旋转柳叶刀天文长秒针（带准星圆环、菱形柳叶针身、针尖箭头与拖尾虚线弧） */
    lancetHandGeom: THREE.BufferGeometry;
    /** L5c: 绕柳叶刀针尖公转的虚线本轮圆环与双卫星点 */
    epicycleOrbitGeom: THREE.BufferGeometry;
    /** L5d: 曲目进度副照准长针 */
    alidadeHandGeom: THREE.BufferGeometry;
    /** 全部红宝石/冰晶轴承闪光盖（仿真鼓面高光层） */
    jewelsFlareGeom: THREE.BufferGeometry;
    dispose: () => void;
}

/** 构建完整一套 3D 空间天文时计的 BufferGeometry 集合 */
export const buildSpatialPendoloGeometrySet = (
    R: number,
    lyricRingR: number,
    depthMul: number,
    palette: SpatialPendoloPalette,
): SpatialPendoloGeometrySet => {
    const d = Math.max(0.45, depthMul);
    const anchors = resolveSpatialPendoloAnchors(R, lyricRingR, d);
    // 世界空间基准线宽（在 2.8m 视距下约 2.6~4.2 像素，兼顾双 4K 锐利度与抗闪烁）
    const sw = R * 0.0030;
    const zBasePlate = -0.088 * d;

    // ------------------------------------------------------------------------
    // 1. L0 外层天球 60 刻度星轨环 + 独立三维进动浑天仪双星环 + 星座微粒与行星靶标 (☉)
    // ------------------------------------------------------------------------
    const celestial = new SpatialClockMeshBuilder();
    const armillaryA = new SpatialClockMeshBuilder();
    const armillaryB = new SpatialClockMeshBuilder();
    {
        const outerCelestialR = R * 1.36;
        const zCel = -0.145 * d;
        celestial.appendCircleXY(0, 0, outerCelestialR, zCel, sw * 0.72, palette.lineFaint, 144);
        celestial.appendCircleXY(0, 0, R * 1.18, zCel * 0.65, sw * 0.55, scaleAlpha(palette.lineFaint, 0.68), 120);

        for (let i = 0; i < 60; i += 1) {
            const a = (i * TAU) / 60;
            const isMajor = i % 5 === 0;
            const len = isMajor ? R * 0.032 : R * 0.016;
            const r0 = outerCelestialR - len;
            celestial.appendLineXY(
                r0 * Math.cos(a), r0 * Math.sin(a),
                outerCelestialR * Math.cos(a), outerCelestialR * Math.sin(a),
                zCel,
                isMajor ? sw * 0.95 : sw * 0.62,
                isMajor ? palette.lineSubtle : palette.lineFaint,
            );
        }

        // 两条独立在三维空间缓慢陀螺进动的浑天仪细环（带小节点与刻度，强化球体三维空间包络）
        armillaryA.appendCircleXY(0, 0, R * 1.28, 0, sw * 0.62, scaleAlpha(palette.lineSubtle, 0.55), 136);
        armillaryA.appendDashedArcXY(0, 0, R * 1.255, 0, TAU, 0, sw * 0.48, scaleAlpha(palette.lineFaint, 0.72), 48, 0.45);
        armillaryA.appendFilledSectorXY(R * 1.28, 0, R * 0.009, 0, TAU, 0, palette.lineBright, 14);
        armillaryA.appendFilledSectorXY(-R * 1.28, 0, R * 0.009, 0, TAU, 0, palette.lineMedium, 14);

        armillaryB.appendCircleXY(0, 0, R * 1.22, 0, sw * 0.55, scaleAlpha(palette.accentMedium, 0.34), 128);
        armillaryB.appendCircleXY(0, R * 1.22, R * 0.015, 0, sw * 0.65, scaleAlpha(palette.accentBright, 0.62), 20);
        armillaryB.appendFilledSectorXY(0, -R * 1.22, R * 0.008, 0, TAU, 0, palette.accentBright, 14);

        // 参考图左上外侧 (~10:15) 标志性的日心靶标符号 ☉ 与散布在 3D 球壳深度的星点
        const bullseyeX = -R * 1.26;
        const bullseyeY = R * 0.46;
        const bullseyeZ = 0.07 * d;
        celestial.appendCircleXY(bullseyeX, bullseyeY, R * 0.019, bullseyeZ, sw * 0.7, palette.lineSubtle, 24);
        celestial.appendFilledSectorXY(bullseyeX, bullseyeY, R * 0.0065, 0, TAU, bullseyeZ, palette.lineBright, 12);

        // 确定性伪随机分布的 3D 环绕星点（前后错落 ΔZ ≈ ±26cm）
        for (let i = 0; i < 38; i += 1) {
            const seedA = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
            const seedB = Math.sin(i * 78.233 + 1.7321) * 24634.6345;
            const seedC = Math.sin(i * 39.425 + 9.113) * 15731.743;
            const fracA = seedA - Math.floor(seedA);
            const fracB = seedB - Math.floor(seedB);
            const fracC = seedC - Math.floor(seedC);
            const ang = fracA * TAU;
            const rad = R * (1.06 + fracB * 0.54);
            const sz = (fracC - 0.5) * 0.50 * d;
            const starR = R * (0.0038 + (i % 5 === 0 ? 0.0050 : 0.0018) * fracB);
            const col = i % 5 === 0 ? palette.lineBright : palette.lineSubtle;
            celestial.appendFilledSectorXY(rad * Math.cos(ang), rad * Math.sin(ang), starR, 0, TAU, sz, col, 10);
        }
    }

    // ------------------------------------------------------------------------
    // 2. L1 主 36 齿 3D 挤压外框棘轮 (main-esc)
    // ------------------------------------------------------------------------
    const mainEsc = new SpatialClockMeshBuilder();
    {
        const zEsc = -0.105 * d;
        const thick = 0.036 * d;
        const outerTeeth = trapezoidalGearPoints(R * 1.035, 36, R * 0.044);
        const innerCutout = circlePoints(0, 0, R * 0.945, 96);

        mainEsc.appendShapePlateXY(outerTeeth, [innerCutout], zEsc + thick * 0.5, palette.plateFill);
        mainEsc.appendExtrudedContour3D(
            outerTeeth,
            zEsc,
            thick,
            sw * 1.35,
            palette.lineBright,
            palette.wallFill,
            2,
        );
        mainEsc.appendExtrudedCircle3D(0, 0, R * 0.952, zEsc, thick * 0.78, sw * 0.95, palette.lineMedium, palette.wallFill, 108);

        // 内部 6 根精细结构主辐条 + 48 道机刻雕花放射暗纹 + 12 颗铆钉环
        for (let i = 0; i < 6; i += 1) {
            const a = (i * TAU) / 6 + Math.PI / 6;
            mainEsc.appendLineXY(
                R * 0.22 * Math.cos(a), R * 0.22 * Math.sin(a),
                R * 0.88 * Math.cos(a), R * 0.88 * Math.sin(a),
                zEsc + thick * 0.35,
                sw * 0.88,
                palette.lineSubtle,
            );
        }
        for (let i = 0; i < 48; i += 1) {
            const a = (i * TAU) / 48;
            const r0 = i % 2 === 0 ? R * 0.58 : R * 0.67;
            mainEsc.appendLineXY(
                r0 * Math.cos(a), r0 * Math.sin(a),
                R * 0.875 * Math.cos(a), R * 0.875 * Math.sin(a),
                zEsc + thick * 0.2,
                sw * 0.45,
                scaleAlpha(palette.lineFaint, 0.72),
            );
        }
        for (let i = 0; i < 12; i += 1) {
            const a = (i * TAU) / 12 + Math.PI / 12;
            mainEsc.appendCircleXY(
                R * 0.972 * Math.cos(a),
                R * 0.972 * Math.sin(a),
                R * 0.0085,
                zEsc + thick * 0.52,
                sw * 0.65,
                palette.lineSubtle,
                16,
            );
        }
    }

    // ------------------------------------------------------------------------
    // 3. L2 精密 180 刻度内章环 + 12 立体浮凸矩形时标块 + 右侧星盘辅圈 (参考图核心特征)
    // ------------------------------------------------------------------------
    const chapter = new SpatialClockMeshBuilder();
    {
        const zChap = -0.048 * d;
        const thick = 0.022 * d;
        const rInner = R * 0.882;
        const rMid = R * 0.906;
        const rOuter = R * 0.942;

        chapter.appendExtrudedCircle3D(0, 0, rOuter, zChap, thick, sw * 1.05, palette.lineMedium, palette.wallFill, 112);
        chapter.appendExtrudedCircle3D(0, 0, rInner, zChap, thick * 0.8, sw * 0.95, palette.lineMedium, palette.wallFill, 112);
        chapter.appendCircleXY(0, 0, R * 0.855, zChap - thick * 0.2, sw * 0.6, palette.lineFaint, 96);
        chapter.appendCircleXY(0, 0, R * 0.52, zBasePlate, sw * 0.55, palette.lineFaint, 84);
        chapter.appendCircleXY(0, 0, R * 0.31, zBasePlate, sw * 0.5, scaleAlpha(palette.lineFaint, 0.75), 64);

        // 180 格精密游标细刻度
        for (let i = 0; i < 180; i += 1) {
            if (i % 15 === 0) continue; // 留给 12 立体时标块
            const a = (i * TAU) / 180;
            const isFive = i % 5 === 0;
            const r0 = isFive ? rInner + (rMid - rInner) * 0.25 : rMid;
            chapter.appendLineXY(
                r0 * Math.cos(a), r0 * Math.sin(a),
                rOuter * Math.cos(a), rOuter * Math.sin(a),
                zChap + thick * 0.52,
                isFive ? sw * 0.82 : sw * 0.52,
                isFive ? palette.lineSubtle : palette.lineFaint,
            );
        }

        // 12 枚立体浮凸半透矩形时标（参考图中 12点/11点/10点/9点等醒目的半透长方条块）
        for (let h = 0; h < 12; h += 1) {
            const a = (h * TAU) / 12;
            const isCardinal = h % 3 === 0;
            const barHalfAng = isCardinal ? 0.015 : 0.011;
            const barIn = isCardinal ? R * 0.835 : R * 0.876;
            const barOut = rOuter;
            const pts: Vec2[] = [
                { x: barIn * Math.cos(a - barHalfAng), y: barIn * Math.sin(a - barHalfAng) },
                { x: barOut * Math.cos(a - barHalfAng), y: barOut * Math.sin(a - barHalfAng) },
                { x: barOut * Math.cos(a + barHalfAng), y: barOut * Math.sin(a + barHalfAng) },
                { x: barIn * Math.cos(a + barHalfAng), y: barIn * Math.sin(a + barHalfAng) },
            ];
            const zBar = zChap + thick * 0.65;
            const barFill = isCardinal ? scaleAlpha(palette.lineBright, 0.34) : scaleAlpha(palette.lineMedium, 0.26);
            chapter.appendShapePlateXY(pts, [], zBar + 0.003 * d, barFill);
            chapter.appendExtrudedContour3D(
                pts,
                zBar,
                0.006 * d,
                sw * 0.72,
                isCardinal ? palette.lineBright : palette.lineMedium,
                palette.wallFill,
            );
        }

        // 参考图右半盘内部的 4 个轻盈行星辅圈（72°、28°、-34°、-88°）
        for (const deg of [76, 28, -36, -88]) {
            const rad = (deg * Math.PI) / 180;
            const cx = R * 0.49 * Math.cos(rad);
            const cy = R * 0.49 * Math.sin(rad);
            chapter.appendCircleXY(cx, cy, R * 0.145, zChap - 0.005 * d, sw * 0.68, palette.lineSubtle, 48);
        }

        // 各固定齿轮轴到底盘的贯通立柱与宝石底座
        for (const ax of [
            anchors.starBalance,
            anchors.leftGreat,
            anchors.upperLeft,
            anchors.lowerLeft,
            anchors.transHoled,
            anchors.idlerGear,
            anchors.secondGear,
        ]) {
            chapter.appendAxleAndJewel3D(ax.x, ax.y, zBasePlate, ax.z + 0.016 * d, R * 0.016, palette, sw);
        }
        chapter.appendAxleAndJewel3D(0, 0, zBasePlate, 0.198 * d, R * 0.022, palette, sw * 1.15);
    }

    // ------------------------------------------------------------------------
    // 4. L3a 中心 12 齿 3D 太阳轮枢纽 (centralSunGeom)
    // ------------------------------------------------------------------------
    const centralSun = new SpatialClockMeshBuilder();
    {
        const zSun = 0.026 * d;
        const thick = 0.028 * d;
        const sunPts = trapezoidalGearPoints(R * 0.228, 12, R * 0.028);
        const sunHole = circlePoints(0, 0, R * 0.184, 48);
        centralSun.appendShapePlateXY(sunPts, [sunHole], zSun + thick * 0.5, palette.accentFill);
        centralSun.appendExtrudedContour3D(sunPts, zSun, thick, sw * 1.25, palette.lineBright, palette.accentWallFill, 2);
        centralSun.appendExtrudedCircle3D(0, 0, R * 0.188, zSun, thick * 0.85, sw * 1.0, palette.lineMedium, palette.wallFill, 56);
    }

    // ------------------------------------------------------------------------
    // 5. L3b 左侧 9 点钟 64 细齿 Y 型三辐镂空大轮 (参考图左翼主视觉！)
    // ------------------------------------------------------------------------
    const leftGreat = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.leftGreat;
        const thick = 0.026 * d;
        const outerPts = fineInvoluteGearPoints(r, 64, R * 0.026);
        const rimInnerR = r * 0.86;
        const hubOuterR = r * 0.50;
        const spokeHalfAng = 0.105;
        // 参考图中 Y 型三根双线主辐条：正上 90°、左下 210°、右下 330°
        const spokeAngles = [Math.PI * 0.5, (7 * Math.PI) / 6, (11 * Math.PI) / 6];
        const windows: Vec2[][] = [];
        for (let s = 0; s < 3; s += 1) {
            const aStart = spokeAngles[s] + spokeHalfAng;
            const aEnd = (s === 2 ? spokeAngles[0] + TAU : spokeAngles[s + 1]) - spokeHalfAng;
            windows.push(buildSectorWindowPoints(hubOuterR, rimInnerR, aStart, aEnd, 18));
        }
        const centerBore = circlePoints(0, 0, r * 0.14, 24);
        leftGreat.appendShapePlateXY(outerPts, [...windows, centerBore], z + thick * 0.5, palette.plateFill);
        leftGreat.appendExtrudedContour3D(outerPts, z, thick, sw * 1.05, palette.lineBright, palette.wallFill, 6);
        leftGreat.appendCircleXY(0, 0, r * 0.905, z + thick * 0.51, sw * 0.85, palette.lineMedium, 84);
        for (const win of windows) {
            leftGreat.appendExtrudedContour3D(win, z, thick * 0.82, sw * 0.92, palette.lineMedium, palette.wallFill);
        }
        // Y 型辐条中轴加强筋线
        for (const ang of spokeAngles) {
            leftGreat.appendLineXY(
                r * 0.16 * Math.cos(ang), r * 0.16 * Math.sin(ang),
                rimInnerR * Math.cos(ang), rimInnerR * Math.sin(ang),
                z + thick * 0.52,
                sw * 0.75,
                palette.lineSubtle,
            );
        }
    }

    // ------------------------------------------------------------------------
    // 6. L3c 左侧 9 点钟同轴上层双圈细齿复合轮 (leftCompoundPinionGeom)
    // ------------------------------------------------------------------------
    const leftPinion = new SpatialClockMeshBuilder();
    {
        const r = anchors.leftGreat.innerR;
        const z = anchors.leftGreat.innerZ;
        const thick = 0.016 * d;
        const outerPts = fineInvoluteGearPoints(r, 36, R * 0.022);
        const innerTeeth = fineInvoluteGearPoints(r * 0.72, 28, R * 0.017);
        const bore = circlePoints(0, 0, r * 0.24, 24);

        leftPinion.appendShapePlateXY(outerPts, [bore], z + thick * 0.5, palette.accentFill);
        leftPinion.appendExtrudedContour3D(outerPts, z, thick, sw * 0.95, palette.lineBright, palette.accentWallFill, 4);
        leftPinion.appendPolylineXY(innerTeeth, z + thick * 0.54, sw * 0.78, palette.lineMedium, true);
        leftPinion.appendCircleXY(0, 0, r * 0.82, z + thick * 0.52, sw * 0.75, palette.lineMedium, 56);
        leftPinion.appendCircleXY(0, 0, r * 0.54, z + thick * 0.52, sw * 0.7, palette.lineSubtle, 44);
        for (let i = 0; i < 4; i += 1) {
            const a = (i * TAU) / 4;
            leftPinion.appendLineXY(
                r * 0.20 * Math.cos(a), r * 0.20 * Math.sin(a),
                r * 0.54 * Math.cos(a), r * 0.54 * Math.sin(a),
                z + thick * 0.54,
                sw * 0.75,
                palette.lineMedium,
            );
        }
    }

    // 通用多辐镂空细齿过渡轮构建函数（10:30 四辐轮 & 7:30 六辐轮）
    const buildSpokedFineWheel = (
        radius: number,
        z: number,
        teeth: number,
        spokes: number,
        spokePhaseRad: number,
    ): THREE.BufferGeometry => {
        const b = new SpatialClockMeshBuilder();
        const thick = 0.015 * d;
        const outerPts = fineInvoluteGearPoints(radius, teeth, R * 0.021);
        const rimIn = radius * 0.80;
        const hubOut = radius * 0.25;
        const halfSpoke = spokes === 4 ? 0.13 : 0.11;
        const step = TAU / spokes;
        const windows: Vec2[][] = [];
        for (let i = 0; i < spokes; i += 1) {
            const a0 = spokePhaseRad + i * step + halfSpoke;
            const a1 = spokePhaseRad + (i + 1) * step - halfSpoke;
            windows.push(buildSectorWindowPoints(hubOut, rimIn, a0, a1, 10));
        }
        const bore = circlePoints(0, 0, radius * 0.11, 20);
        b.appendShapePlateXY(outerPts, [...windows, bore], z + thick * 0.5, palette.plateFill);
        b.appendExtrudedContour3D(outerPts, z, thick, sw * 0.92, palette.lineMedium, palette.wallFill, 6);
        b.appendCircleXY(0, 0, radius * 0.86, z + thick * 0.51, sw * 0.72, palette.lineSubtle, 56);
        for (const win of windows) {
            b.appendExtrudedContour3D(win, z, thick * 0.8, sw * 0.82, palette.lineMedium, palette.wallFill);
        }
        b.appendCircleXY(0, 0, hubOut, z + thick * 0.52, sw * 0.82, palette.lineMedium, 32);
        return b.toBufferGeometry();
    };

    const upperLeftWheelGeom = buildSpokedFineWheel(anchors.upperLeft.r, anchors.upperLeft.z, 38, 4, 0.42);
    const lowerLeftWheelGeom = buildSpokedFineWheel(anchors.lowerLeft.r, anchors.lowerLeft.z, 42, 6, 0.18);

    // ------------------------------------------------------------------------
    // 7. L3f 右侧 3 点钟 14 齿幽灵辅轮 (rightPlanetWheelGeom)
    // ------------------------------------------------------------------------
    const rightPlanet = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.rightPlanet;
        const pts = trapezoidalGearPoints(r, 12, R * 0.022);
        rightPlanet.appendExtrudedContour3D(pts, z, 0.010 * d, sw * 0.72, palette.lineSubtle, scaleAlpha(palette.wallFill, 0.6));
        rightPlanet.appendCircleXY(0, 0, r * 0.78, z + 0.005 * d, sw * 0.58, palette.lineFaint, 40);
    }

    // ------------------------------------------------------------------------
    // 8. L4a~c 顶部 12:30 20 齿五角星摆轮 + 3D 螺旋游丝 + 3D 立体五角星徽章
    // ------------------------------------------------------------------------
    const starBalanceWheel = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.starBalance;
        const thick = 0.028 * d;
        const outerPts = trapezoidalGearPoints(r, 20, R * 0.032);
        const innerHole = circlePoints(0, 0, r * 0.42, 48);
        starBalanceWheel.appendShapePlateXY(outerPts, [innerHole], z + thick * 0.5, palette.accentFill);
        starBalanceWheel.appendExtrudedContour3D(outerPts, z, thick, sw * 1.25, palette.accentBright, palette.accentWallFill, 2);
        for (const ringFrac of [0.80, 0.72, 0.63, 0.52]) {
            starBalanceWheel.appendCircleXY(
                0, 0,
                r * ringFrac,
                z + thick * 0.52,
                ringFrac === 0.80 ? sw * 0.9 : sw * 0.62,
                ringFrac === 0.80 ? palette.lineMedium : palette.lineSubtle,
                56,
            );
        }
    }

    const hairspring3D = new SpatialClockMeshBuilder();
    {
        const { r } = anchors.starBalance;
        const coils = 3.5;
        const steps = 210;
        const startR = r * 0.36;
        const endR = r * 0.78;
        const z0 = -0.008 * d;
        const z1 = 0.024 * d;
        for (let i = 0; i < steps; i += 1) {
            const t0 = i / steps;
            const t1 = (i + 1) / steps;
            const a0 = t0 * coils * TAU;
            const a1 = t1 * coils * TAU;
            const rad0 = startR + (endR - startR) * Math.pow(t0, 0.92);
            const rad1 = startR + (endR - startR) * Math.pow(t1, 0.92);
            hairspring3D.appendStrut3D(
                rad0 * Math.cos(a0), rad0 * Math.sin(a0), z0 + (z1 - z0) * (1 - t0),
                rad1 * Math.cos(a1), rad1 * Math.sin(a1), z0 + (z1 - z0) * (1 - t1),
                sw * 0.62,
                palette.accentMedium,
            );
        }
    }

    const starEmblem3D = new SpatialClockMeshBuilder();
    {
        const { r } = anchors.starBalance;
        const starPts = buildFivePointStarPoints(r * 0.255, r * 0.112);
        starEmblem3D.appendShapePlateXY(starPts, [], 0.007 * d, scaleAlpha(palette.accentFill, 1.35));
        starEmblem3D.appendExtrudedContour3D(
            starPts,
            0,
            0.014 * d,
            sw * 1.05,
            palette.accentBright,
            palette.accentWallFill,
            1,
        );
    }

    // ------------------------------------------------------------------------
    // 9. L4d~g 右下 5:00 五圆孔大传动轮 + 4:40 惰轮 + 4:25 秒针双层擒纵轮
    // ------------------------------------------------------------------------
    const transHoled = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.transHoled;
        const thick = 0.026 * d;
        const outerPts = trapezoidalGearPoints(r, 24, R * 0.030);
        const holeOrbit = r * 0.56;
        const holeR = r * 0.145;
        const holes: Vec2[][] = [circlePoints(0, 0, r * 0.22, 32)];
        for (let i = 0; i < 5; i += 1) {
            const a = (i * TAU) / 5 + 0.25;
            holes.push(circlePoints(holeOrbit * Math.cos(a), holeOrbit * Math.sin(a), holeR, 28));
        }

        transHoled.appendShapePlateXY(outerPts, holes, z + thick * 0.5, palette.plateFill);
        transHoled.appendExtrudedContour3D(outerPts, z, thick, sw * 1.15, palette.lineBright, palette.wallFill, 4);
        transHoled.appendCircleXY(0, 0, r * 0.87, z + thick * 0.52, sw * 0.9, palette.lineMedium, 72);
        transHoled.appendCircleXY(0, 0, r * 0.81, z + thick * 0.52, sw * 0.65, palette.lineSubtle, 64);
        transHoled.appendExtrudedCircle3D(0, 0, r * 0.22, z, thick * 0.9, sw * 0.95, palette.lineMedium, palette.wallFill, 36);

        for (let i = 0; i < 5; i += 1) {
            const a = (i * TAU) / 5 + 0.25;
            transHoled.appendExtrudedCircle3D(
                holeOrbit * Math.cos(a),
                holeOrbit * Math.sin(a),
                holeR,
                z,
                thick * 0.92,
                sw * 0.9,
                palette.lineMedium,
                palette.wallFill,
                28,
            );
        }

        // 精细日内瓦平行条纹
        const clipR = r * 0.79;
        for (let i = -4; i <= 4; i += 1) {
            const yOff = (i / 5) * clipR;
            const halfChord = Math.sqrt(Math.max(0, clipR * clipR - yOff * yOff));
            if (halfChord > R * 0.02) {
                transHoled.appendLineXY(-halfChord, yOff, halfChord, yOff, z + thick * 0.48, sw * 0.45, palette.lineFaint);
            }
        }
    }

    const idlerWheel = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.idlerGear;
        const thick = 0.015 * d;
        const pts = trapezoidalGearPoints(r, 12, R * 0.020);
        const bore = circlePoints(0, 0, r * 0.36, 24);
        idlerWheel.appendShapePlateXY(pts, [bore], z + thick * 0.5, palette.plateFill);
        idlerWheel.appendExtrudedContour3D(pts, z, thick, sw * 0.95, palette.lineMedium, palette.wallFill, 2);
        idlerWheel.appendCircleXY(0, 0, r * 0.68, z + thick * 0.52, sw * 0.72, palette.lineSubtle, 32);
    }

    const secondWheel = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.secondGear;
        const thick = 0.017 * d;
        const pts = trapezoidalGearPoints(r, 16, R * 0.023);
        const bore = circlePoints(0, 0, r * 0.75, 36);
        secondWheel.appendShapePlateXY(pts, [bore], z + thick * 0.5, palette.accentFill);
        secondWheel.appendExtrudedContour3D(pts, z, thick, sw * 1.05, palette.accentMedium, palette.accentWallFill, 2);
        secondWheel.appendCircleXY(0, 0, r * 0.80, z + thick * 0.52, sw * 0.85, palette.lineMedium, 44);
    }

    const secondSpoke = new SpatialClockMeshBuilder();
    {
        const { r, z } = anchors.secondGear;
        const zSp = z + 0.010 * d;
        secondSpoke.appendCircleXY(0, 0, r * 0.26, zSp, sw * 0.8, palette.lineMedium, 24);
        for (let i = 0; i < 4; i += 1) {
            const a = (i * TAU) / 4;
            secondSpoke.appendLineXY(
                r * 0.26 * Math.cos(a), r * 0.26 * Math.sin(a),
                r * 0.76 * Math.cos(a), r * 0.76 * Math.sin(a),
                zSp,
                sw * 0.75,
                palette.lineSubtle,
            );
            const ha = a + Math.PI * 0.25;
            secondSpoke.appendCircleXY(
                r * 0.52 * Math.cos(ha),
                r * 0.52 * Math.sin(ha),
                r * 0.13,
                zSp,
                sw * 0.7,
                palette.lineSubtle,
                20,
            );
        }
    }

    // ------------------------------------------------------------------------
    // 10. L5a 水平春分/秋分焦点长轴（右端指向当前激活歌词箭头 + 左端月相盘与双箭头弯弧轨道）
    // ------------------------------------------------------------------------
    const equinoxAxis = new SpatialClockMeshBuilder();
    {
        const zAx = 0.172 * d;
        const rightTipX = Math.max(R * 1.12, lyricRingR - R * 0.045);
        // 右半段：从中心直指当前焦点歌词，外缘段加亮与雕塑感箭头
        equinoxAxis.appendLineXY(0, 0, R * 0.80, 0, zAx, sw * 0.85, palette.lineMedium);
        equinoxAxis.appendLineXY(R * 0.80, 0, rightTipX - R * 0.02, 0, zAx, sw * 1.35, palette.accentBright);
        equinoxAxis.appendArrowHeadXY(rightTipX, 0, 0, R * 0.036, R * 0.016, zAx, palette.accentBright);

        // 左半段（参考图 9 点钟外侧月相星轨结构）：穿过左侧大轮直达月相盘 (-1.20R)
        const moonX = -R * 1.20;
        const moonR = R * 0.025;
        equinoxAxis.appendLineXY(-R * 1.175, 0, 0, 0, zAx, sw * 0.78, palette.lineSubtle);
        // 轴上星体小节点
        equinoxAxis.appendCircleXY(-R * 0.35, 0, R * 0.014, zAx + 0.001, sw * 0.72, palette.lineMedium, 20);
        equinoxAxis.appendFilledSectorXY(-R * 1.09, 0, R * 0.013, 0, TAU, zAx + 0.001, palette.lineMedium, 18);
        // 半涂满月相圆盘（左半实心弦月 + 完整圆轮廓）
        equinoxAxis.appendFilledSectorXY(moonX, 0, moonR, Math.PI * 0.5, Math.PI * 1.5, zAx + 0.001, palette.lineMedium, 20);
        equinoxAxis.appendCircleXY(moonX, 0, moonR, zAx + 0.0015, sw * 0.88, palette.lineBright, 28);

        // 穿过月相盘的外侧双箭头弯弧轨道 + 内侧同心虚线轨道
        const arcCx = -R * 0.78;
        const arcR = R * 0.42; // arcCx - arcR = -1.20R 恰好穿过月相盘中心！
        const aTop = Math.PI - 1.14;
        const aBot = Math.PI + 1.14;
        equinoxAxis.appendArcXY(arcCx, 0, arcR, aTop, aBot, zAx, sw * 0.82, palette.lineMedium, 64);
        equinoxAxis.appendArrowHeadXY(
            arcCx + arcR * Math.cos(aTop),
            arcR * Math.sin(aTop),
            aTop - Math.PI * 0.5,
            R * 0.028,
            R * 0.012,
            zAx,
            palette.lineMedium,
        );
        equinoxAxis.appendArrowHeadXY(
            arcCx + arcR * Math.cos(aBot),
            arcR * Math.sin(aBot),
            aBot + Math.PI * 0.5,
            R * 0.028,
            R * 0.012,
            zAx,
            palette.lineMedium,
        );
        equinoxAxis.appendDashedArcXY(-R * 0.68, 0, R * 0.39, Math.PI - 1.05, Math.PI + 1.05, zAx - 0.003 * d, sw * 0.62, palette.lineSubtle, 28, 0.52);
    }

    // ------------------------------------------------------------------------
    // 11. L5b~c 旋转柳叶刀天文长秒针 + 本轮虚线星环（参考图 11 点钟标志性指针系统！）
    // ------------------------------------------------------------------------
    const lancetHand = new SpatialClockMeshBuilder();
    {
        const zHand = 0.194 * d;
        // 沿局部 +X 方向构建，运行时绕 Z 轴平滑旋转
        lancetHand.appendLineXY(-R * 0.14, 0, R * 0.728, 0, zHand, sw * 0.92, palette.lineBright);
        // 0.76R 准星小圆环
        lancetHand.appendCircleXY(R * 0.76, 0, R * 0.026, zHand + 0.001, sw * 0.95, palette.lineBright, 28);
        // 0.79R ~ 0.98R 菱形柳叶刀针身（带 3D 厚度与半透填充）
        const bladePts: Vec2[] = [
            { x: R * 0.79, y: 0 },
            { x: R * 0.86, y: R * 0.016 },
            { x: R * 0.99, y: 0 },
            { x: R * 0.86, y: -R * 0.016 },
        ];
        lancetHand.appendShapePlateXY(bladePts, [], zHand + 0.003 * d, scaleAlpha(palette.lineBright, 0.55));
        lancetHand.appendExtrudedContour3D(bladePts, zHand, 0.007 * d, sw * 0.88, palette.lineBright, palette.accentWallFill);
        // 针尖细轴与末端箭头 (1.11R)
        lancetHand.appendLineXY(R * 0.99, 0, R * 1.095, 0, zHand, sw * 0.95, palette.accentBright);
        lancetHand.appendArrowHeadXY(R * 1.12, 0, 0, R * 0.032, R * 0.014, zHand, palette.accentBright);

        // 针尖后方顺时针拖尾虚线星轨弧 + 末端亮星节点（参考图顶部虚线弧！）
        const trailSpan = 0.56;
        lancetHand.appendDashedArcXY(0, 0, R * 1.15, -trailSpan, -0.04, zHand - 0.004 * d, sw * 0.68, palette.lineSubtle, 22, 0.54);
        lancetHand.appendFilledSectorXY(
            R * 1.15 * Math.cos(-trailSpan),
            R * 1.15 * Math.sin(-trailSpan),
            R * 0.011,
            0, TAU,
            zHand - 0.003 * d,
            palette.lineBright,
            16,
        );
    }

    // 围绕柳叶刀针身 (x = 0.90R, y = 0) 独立自转的虚线本轮圆环与卫星微点
    const epicycleOrbit = new SpatialClockMeshBuilder();
    {
        const zEpi = 0.200 * d;
        const epiR = R * 0.235;
        epicycleOrbit.appendDashedArcXY(0, 0, epiR, 0, TAU, zEpi, sw * 0.72, palette.lineMedium, 44, 0.55);
        epicycleOrbit.appendFilledSectorXY(epiR, 0, R * 0.009, 0, TAU, zEpi + 0.001, palette.accentBright, 14);
        epicycleOrbit.appendCircleXY(-epiR * 0.707, epiR * 0.707, R * 0.011, zEpi + 0.001, sw * 0.65, palette.lineBright, 16);
    }

    // ------------------------------------------------------------------------
    // 12. L5d 曲目进度副照准长针（参考图 ~7 点钟细长照准线）
    // ------------------------------------------------------------------------
    const alidadeHand = new SpatialClockMeshBuilder();
    {
        const zAli = 0.156 * d;
        alidadeHand.appendLineXY(-R * 0.18, 0, R * 1.03, 0, zAli, sw * 0.68, palette.lineSubtle);
        alidadeHand.appendArrowHeadXY(R * 0.95, 0, 0, R * 0.026, R * 0.011, zAli, palette.lineMedium);
    }

    // ------------------------------------------------------------------------
    // 13. 宝石轴承闪光叠加层（仿真鼓面击打瞬间高亮脉冲）
    // ------------------------------------------------------------------------
    const jewelsFlare = new SpatialClockMeshBuilder();
    {
        const flareCol = toLinearRgba('#ffffff', 0.85);
        const addFlare = (x: number, y: number, z: number, rad: number) => {
            jewelsFlare.appendFilledSectorXY(x, y, rad, 0, TAU, z + 0.018 * d, flareCol, 20);
            jewelsFlare.appendCircleXY(x, y, rad * 1.75, z + 0.018 * d, sw * 0.8, scaleAlpha(flareCol, 0.55), 24);
        };
        addFlare(0, 0, 0.192 * d, R * 0.018);
        addFlare(anchors.starBalance.x, anchors.starBalance.y, anchors.starBalance.z, R * 0.014);
        addFlare(anchors.leftGreat.x, anchors.leftGreat.y, anchors.leftGreat.innerZ, R * 0.014);
        addFlare(anchors.upperLeft.x, anchors.upperLeft.y, anchors.upperLeft.z, R * 0.012);
        addFlare(anchors.lowerLeft.x, anchors.lowerLeft.y, anchors.lowerLeft.z, R * 0.012);
        addFlare(anchors.transHoled.x, anchors.transHoled.y, anchors.transHoled.z, R * 0.014);
        addFlare(anchors.secondGear.x, anchors.secondGear.y, anchors.secondGear.z, R * 0.012);
    }

    const geoms = {
        celestialOuterGeom: celestial.toBufferGeometry(),
        armillaryRingAGeom: armillaryA.toBufferGeometry(),
        armillaryRingBGeom: armillaryB.toBufferGeometry(),
        mainEscWheelGeom: mainEsc.toBufferGeometry(),
        chapterAndBaseGeom: chapter.toBufferGeometry(),
        centralSunGeom: centralSun.toBufferGeometry(),
        leftGreatWheelGeom: leftGreat.toBufferGeometry(),
        leftCompoundPinionGeom: leftPinion.toBufferGeometry(),
        upperLeftWheelGeom,
        lowerLeftWheelGeom,
        rightPlanetWheelGeom: rightPlanet.toBufferGeometry(),
        starBalanceWheelGeom: starBalanceWheel.toBufferGeometry(),
        hairspring3DGeom: hairspring3D.toBufferGeometry(),
        starEmblem3DGeom: starEmblem3D.toBufferGeometry(),
        transHoledWheelGeom: transHoled.toBufferGeometry(),
        idlerWheelGeom: idlerWheel.toBufferGeometry(),
        secondWheelGeom: secondWheel.toBufferGeometry(),
        secondSpokeGeom: secondSpoke.toBufferGeometry(),
        equinoxFocalAxisGeom: equinoxAxis.toBufferGeometry(),
        lancetHandGeom: lancetHand.toBufferGeometry(),
        epicycleOrbitGeom: epicycleOrbit.toBufferGeometry(),
        alidadeHandGeom: alidadeHand.toBufferGeometry(),
        jewelsFlareGeom: jewelsFlare.toBufferGeometry(),
    };

    return {
        anchors,
        ...geoms,
        dispose: () => {
            Object.values(geoms).forEach(g => g.dispose());
        },
    };
};
