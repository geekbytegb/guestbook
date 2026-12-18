import test from "node:test";
import assert from "node:assert/strict";
import { fitInk } from "../src/fitInk.ts";
test("태블릿 회전 후 서명 전체가 패드 안에 있고 가로세로 비율이 같다", () => {
  const strokes = [
    {
      points: [
        { x: 0.12, y: 0.11 },
        { x: 0.72, y: 0.71 },
      ],
      size: 1,
    },
  ];
  fitInk(strokes, 0.4);
  const [a, b] = strokes[0].points;
  assert.ok(a.y > 0 && b.y < 0.4);
  assert.ok(Math.abs(b.x - a.x - (b.y - a.y)) < 1e-8);
  const previous = structuredClone(strokes);
  fitInk(strokes, 0.95);
  fitInk(strokes, 0.4);
  assert.deepEqual(strokes, previous);
});
test("이동만으로 충분할 때 선 굵기와 너비 유지", () => {
  const strokes = [
    {
      points: [
        { x: 0.1, y: 0.67 },
        { x: 0.5, y: 0.78 },
      ],
      size: 1,
    },
  ];
  fitInk(strokes, 0.45);
  assert.equal(strokes[0].size, 1);
  assert.equal(strokes[0].points[0].x, 0.1);
  assert.ok(strokes[0].points[1].y < 0.45);
});
