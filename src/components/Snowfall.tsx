import type { CSSProperties } from "react";

const FLAKE_COUNT = 34;

/** 매번 같은 모양이 나오도록 고정된 난수열을 쓴다. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

const random = seeded(2026);
const FLAKES = Array.from({ length: FLAKE_COUNT }, () => {
  const depth = random(); // 0 = 멀리(작고 느림), 1 = 가까이(크고 빠름)
  const duration = 26 - depth * 14 + random() * 6;
  return {
    "--x": `${(random() * 100).toFixed(2)}%`,
    "--size": `${(3 + depth * 7).toFixed(1)}px`,
    "--opacity": (0.18 + depth * 0.5).toFixed(2),
    "--drift": `${((random() - 0.5) * 16).toFixed(1)}vw`,
    "--duration": `${duration.toFixed(1)}s`,
    "--delay": `${(-random() * duration).toFixed(1)}s`,
  } as CSSProperties;
});

/**
 * 배경에 천천히 내리는 눈. CSS 애니메이션만 써서 태블릿을 종일 켜 둬도 부담이 적고,
 * "동작 줄이기" 설정을 켠 기기에서는 표시하지 않는다.
 */
export default function Snowfall() {
  return (
    <div className="snow" aria-hidden="true">
      {FLAKES.map((style, index) => (
        <span key={index} className="flake" style={style} />
      ))}
    </div>
  );
}
