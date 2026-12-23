import type { CSSProperties } from "react";
import styles from "./CardBack.module.css";

/** The back of a card, for one nobody has looked at yet. */
export const CardBack = ({ className = "", style }: { className?: string; style?: CSSProperties }) =>
    <img className={`${styles.back} ${className}`} style={style} src="/card-back.webp" width="336" height="469" alt="" decoding="async" />;
