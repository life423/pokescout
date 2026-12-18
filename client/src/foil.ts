import type { PointerEvent } from "react";

// Tilting a holo card moves the light across it. Over a foil surface the pointer's horizontal
// position sets where the spectrum sits; leaving lets it drift again.
export const foilTilt = {
    onPointerMove(event: PointerEvent<HTMLElement>) {
        if (event.pointerType !== "mouse") return;
        const element = event.currentTarget, box = element.getBoundingClientRect();
        element.dataset.tilt = "";
        element.style.setProperty("--foil-x", `${Math.round((event.clientX - box.left) / Math.max(1, box.width) * 200)}%`);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
        delete event.currentTarget.dataset.tilt;
        event.currentTarget.style.removeProperty("--foil-x");
    },
};
