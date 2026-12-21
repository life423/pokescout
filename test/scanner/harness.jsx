// Mounts the guided camera alone for browser checks. The sent bundle lands on window.__bundle.
import React from "react";
import { createRoot } from "react-dom/client";
import { GuidedCapture } from "../../client/src/components/scanner/GuidedCapture.tsx";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";

export function mount(props) {
    createRoot(document.getElementById("root")).render(React.createElement(GuidedCapture, {
        ...props, onSend: bundle => { window.__bundle = bundle; }, onCancel: () => { window.__cancelled = true; },
    }));
}
