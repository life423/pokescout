// Synthetic grey frames for the scanner checks: a dark table with a bright, textured card on the guide.
import { DEFAULT_INSET, type LumaFrame } from "../../shared/scanner/quality.ts";
import type { CapturedShot } from "../../shared/scanner/capture-bundle.ts";
import type { ShotKind } from "../../shared/scanner/capture-plan.ts";

export const WIDTH = 137, HEIGHT = 192;
export interface Box { left: number; top: number; right: number; bottom: number }
export const onGuide: Box = {
    left: Math.round(WIDTH * DEFAULT_INSET), top: Math.round(HEIGHT * DEFAULT_INSET),
    right: Math.round(WIDTH * (1 - DEFAULT_INSET)) - 1, bottom: Math.round(HEIGHT * (1 - DEFAULT_INSET)) - 1,
};

export function frame(options: { card?: Box | null; light?: number; blur?: boolean; glare?: Box | null; shift?: number; background?: number } = {}): LumaFrame {
    const { card = onGuide, light = 1, blur = false, glare = null, shift = 0, background = 40 } = options;
    const data = new Float32Array(WIDTH * HEIGHT);
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
        const inside = card && x >= card.left && x <= card.right && y >= card.top && y <= card.bottom;
        // Printed detail keeps the card sharp; "blur" swaps it for a smooth ramp.
        const detail = blur ? (x + y) % 200 / 10 : ((x + shift) * 7 + y * 13) % 40;
        let value = (inside ? 160 + detail : background) * light;
        if (glare && x >= glare.left && x <= glare.right && y >= glare.top && y <= glare.bottom) value = 255;
        data[y * WIDTH + x] = Math.min(255, value);
    }
    return { data, width: WIDTH, height: HEIGHT };
}

export const TINY_JPEG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

// Two distinct JPEG payloads. Tests for duplicates explicitly reuse one side.
const BACK_JPEG = TINY_JPEG.replace("AAQSkZJR", "AAQSkZJS");
export function shot(kind: ShotKind, overrides: Partial<CapturedShot> = {}): CapturedShot {
    return {
        kind, source: "camera-auto", capturedAt: "2026-12-20T22:00:00.000Z", retakes: 0,
        image: { type: "image/jpeg", width: 1146, height: 1600, dataUrl: kind === "back" ? BACK_JPEG : TINY_JPEG },
        quality: { verdict: "good", issues: [], warnings: [], checkVersion: "scanner-quality-1",
            metrics: { brightness: 150, sharpness: 300, glareShare: 0, glareHotspot: 0, sidesFound: 4, shineShare: null, shineChange: null } },
        ...overrides,
    };
}
