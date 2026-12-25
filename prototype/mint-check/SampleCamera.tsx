// Stands in for the app's guided camera (scanner/Viewfinder.tsx), in its styles, with a still picture as the view.
import { useEffect, useRef, useState } from "react";
import { BackIcon, CheckIcon } from "../../client/src/components/scanner/icons.tsx";
import { CORNER_TRANSFORM, guideRect } from "../../client/src/components/scanner/frames.ts";
import camera from "../../client/src/components/scanner/GuidedCapture.module.css";
import type { AddPhoto } from "../../client/src/components/grade/mint/MintCheck.tsx";

export function SampleCamera({ look, view, onPhoto, onSkip, onBack }: AddPhoto & { view: string }) {
    const box = useRef<HTMLDivElement>(null), [size, setSize] = useState({ width: 0, height: 0 }), [flash, setFlash] = useState(false);
    useEffect(() => {
        const observer = new ResizeObserver(([entry]) => setSize({ width: entry!.contentRect.width, height: entry!.contentRect.height }));
        observer.observe(box.current!);
        return () => observer.disconnect();
    }, []);
    const rect = look.frame === "card" ? guideRect(size.width, size.height, "card") : null;
    const shoot = () => { setFlash(true); window.setTimeout(() => onPhoto(view), 200); };
    return <div className={camera.overlay} role="dialog" aria-modal="true" aria-label="Take a photo"><div className={camera.screen}>
        <header className={camera.top}>
            <button type="button" className={camera.round} onClick={onBack} aria-label="Back"><BackIcon /></button>
            <p className={camera.title}>{look.ask ?? look.place}</p><span className={camera.spacer} />
        </header>
        <div className={camera.viewfinder} ref={box}>
            <img src={view} alt="" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
            {rect && <div className={camera.guide} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>{["tl", "tr", "bl", "br"].map(at => <span key={at} data-corner={at} />)}</div>}
            {look.frame === "corner" && look.corner && <><div className={camera.bracket} style={{ transform: CORNER_TRANSFORM[look.corner] }} /><div className={camera.mini} data-corner={look.corner}><i /></div></>}
            {look.frame === "spot" && <div className={camera.guide} style={{ left: "12%", right: "12%", top: "18%", bottom: "24%", borderRadius: 20 }}>{["tl", "tr", "bl", "br"].map(at => <span key={at} data-corner={at} />)}</div>}
            {flash && <div className={camera.flash} />}
            <ul className={camera.chips}><li data-ok><CheckIcon />Sharp</li>{look.frame !== "card" && <li data-ok><CheckIcon />No glare</li>}</ul>
        </div>
        <p className={camera.tip}>{look.take}</p>
        <div className={camera.controls}>
            <button type="button" className={camera.quiet} onClick={shoot}>Upload</button>
            <button type="button" className={camera.shutter} onClick={shoot} aria-label="Take the photo"><span /></button>
            <button type="button" className={camera.quiet} onClick={onSkip}>Skip</button>
        </div>
    </div></div>;
}
