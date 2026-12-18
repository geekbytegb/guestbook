// 필기 좌표는 패드 너비 기준이다. 회전 후 새 패드가 낮으면 먼저 위로
// 옮기고, 그래도 넘칠 때만 가로·세로와 펜 굵기를 같은 비율로 줄인다.
export function fitInk(
  strokes: { points: { x: number; y: number }[]; size: number }[],
  ratio: number,
) {
  if (!strokes.length || !Number.isFinite(ratio) || ratio <= 0) return;
  let top = Infinity,
    bottom = 0;
  for (const { points } of strokes)
    for (const { y } of points) {
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  const margin = Math.min(0.02, ratio * 0.1);
  if (bottom <= ratio - margin) return;
  const scale = Math.min(
    1,
    (ratio - 2 * margin) / Math.max(bottom - top, Number.EPSILON),
  );
  const offset = ratio - margin - bottom * scale;
  for (const stroke of strokes) {
    stroke.size *= scale;
    for (const point of stroke.points) {
      if (scale < 1) point.x = 0.5 + (point.x - 0.5) * scale;
      point.y = point.y * scale + offset;
    }
  }
}
