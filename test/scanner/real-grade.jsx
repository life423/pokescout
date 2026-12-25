import { createRoot } from "react-dom/client";
import { PhotoGrader } from "../../client/src/components/grade/PhotoGrader.tsx";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";

export function mount() {
    createRoot(document.getElementById("root")).render(<PhotoGrader />);
}
