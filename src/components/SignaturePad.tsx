import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from "react";
import Icon from "./Icon.tsx";
import { fitInk } from "../fitInk.ts";

export interface SignaturePadHandle {
  /** 손글씨를 PNG(data URL)로 내보낸다. 아무것도 그리지 않았으면 null. */
  toDataURL(): string | null;
}

interface Point {
  /**
   * x·y 모두 캔버스 "너비"에 대한 비율이다.
   * 화면이 회전하거나 크기가 바뀌어 캔버스 비율이 달라져도 글씨가 찌그러지지 않는다.
   */
  x: number;
  y: number;
  /** 필압을 반영한 굵기 배율. */
  weight: number;
}

interface Stroke {
  color: string;
  /** 펜 굵기 배율. */
  size: number;
  points: Point[];
}

const COLORS = [
  { name: "먹색", value: "#1b2140" },
  { name: "빨강", value: "#d92b3a" },
  { name: "파랑", value: "#2f55d4" },
  { name: "초록", value: "#1f8a5f" },
];

const SIZES = [
  { name: "가는 펜", value: 0.6, dot: 6 },
  { name: "보통 펜", value: 1, dot: 10 },
  { name: "굵은 펜", value: 1.8, dot: 16 },
];

const EXPORT_WIDTH = 800;
/** 내보낼 때 글씨 위아래에 남기는 여백 (캔버스 너비 대비). */
const EXPORT_MARGIN = 0.05;
/** 내보내는 이미지의 최소 높이 (캔버스 너비 대비). */
const EXPORT_MIN_HEIGHT = 0.2;
/** 기본 선 굵기 (캔버스 너비 대비). */
const BASE_WIDTH = 0.0065;
/** 이보다 가까운 점은 버린다 (CSS px). */
const MIN_DISTANCE = 1.5;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * 획을 부드러운 곡선으로 그린다.
 * width: 그릴 캔버스의 너비 (좌표와 선 굵기의 기준).
 * from: 이 인덱스의 점부터 이어 그린다 (그리는 도중 추가된 부분만 그릴 때 사용).
 * finish: 마지막 점까지 선을 마무리한다.
 */
function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  width: number,
  from = 0,
  finish = true,
): void {
  const points = stroke.points;
  if (points.length === 0) return;
  const base = width * BASE_WIDTH * stroke.size;
  const px = (p: Point) => p.x * width;
  const py = (p: Point) => p.y * width;

  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (from === 0) {
    const first = points[0];
    ctx.beginPath();
    ctx.arc(px(first), py(first), (base * first.weight) / 2, 0, Math.PI * 2);
    ctx.fill();
  }

  for (let i = Math.max(1, from); i < points.length; i += 1) {
    const prev = points[i - 1];
    const cur = points[i];
    const before = i >= 2 ? points[i - 2] : prev;
    ctx.beginPath();
    ctx.moveTo((px(before) + px(prev)) / 2, (py(before) + py(prev)) / 2);
    ctx.quadraticCurveTo(
      px(prev),
      py(prev),
      (px(prev) + px(cur)) / 2,
      (py(prev) + py(cur)) / 2,
    );
    ctx.lineWidth = (base * (prev.weight + cur.weight)) / 2;
    ctx.stroke();
  }

  if (finish && points.length > 1) {
    const prev = points[points.length - 2];
    const last = points[points.length - 1];
    ctx.beginPath();
    ctx.moveTo((px(prev) + px(last)) / 2, (py(prev) + py(last)) / 2);
    ctx.lineTo(px(last), py(last));
    ctx.lineWidth = base * last.weight;
    ctx.stroke();
  }
}

function toPoint(event: PointerEvent, rect: DOMRect): Point {
  // 펜은 필압을 쓰고, 손가락·마우스는 일정한 굵기로 그린다.
  const pressure =
    event.pointerType === "pen" && event.pressure > 0 ? event.pressure : 0.5;
  const y = Math.min(rect.height, Math.max(0, event.clientY - rect.top));
  return {
    x: clamp01((event.clientX - rect.left) / rect.width),
    y: y / rect.width,
    weight: 0.55 + pressure * 0.9,
  };
}

interface Props {
  ref?: Ref<SignaturePadHandle>;
  /** 획 수가 바뀔 때마다 호출된다. (0 이면 빈 캔버스) */
  onChange?: (strokeCount: number) => void;
}

export default function SignaturePad({ ref, onChange }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const activeRef = useRef<{ pointerId: number; stroke: Stroke } | null>(null);
  const [color, setColor] = useState(COLORS[0].value);
  const [size, setSize] = useState(SIZES[1].value);
  const [strokeCount, setStrokeCount] = useState(0);

  function updateCount() {
    const count = strokesRef.current.length;
    setStrokeCount(count);
    onChange?.(count);
  }

  /** 화면 배율이 적용된 2D 컨텍스트와 CSS 기준 크기를 돌려준다. */
  const getSurface = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return null;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width: canvas.clientWidth, height: canvas.clientHeight };
  }, []);

  const redraw = useCallback(() => {
    const surface = getSurface();
    if (!surface) return;
    const { ctx, width, height } = surface;
    ctx.clearRect(0, 0, width, height);
    for (const stroke of strokesRef.current) {
      drawStroke(ctx, stroke, width);
    }
  }, [getSurface]);

  // 화면 회전·크기 변경 시 캔버스 해상도를 맞추고 다시 그린다.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      if (!canvas.clientWidth || !canvas.clientHeight) return;
      const dpr = window.devicePixelRatio || 1;
      const width = Math.round(canvas.clientWidth * dpr);
      const height = Math.round(canvas.clientHeight * dpr);
      if (canvas.width !== width || canvas.height !== height) {
        activeRef.current = null;
        fitInk(strokesRef.current, canvas.clientHeight / canvas.clientWidth);
        canvas.width = width;
        canvas.height = height;
      }
      redraw();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [redraw]);

  useImperativeHandle(
    ref,
    () => ({
      toDataURL() {
        const canvas = canvasRef.current;
        const strokes = strokesRef.current;
        if (!canvas || strokes.length === 0 || canvas.clientWidth === 0) {
          return null;
        }
        // 글씨가 있는 높이만 잘라 내보낸다. (위아래 빈 종이는 방명록 카드에서 자리만 차지한다.)
        const ratio = canvas.clientHeight / canvas.clientWidth;
        let top = ratio;
        let bottom = 0;
        for (const stroke of strokes) {
          for (const point of stroke.points) {
            top = Math.min(top, point.y);
            bottom = Math.max(bottom, point.y);
          }
        }
        top = Math.max(0, top - EXPORT_MARGIN);
        bottom += EXPORT_MARGIN;
        const height = Math.max(bottom - top, EXPORT_MIN_HEIGHT);
        // 최소 높이보다 작은 글씨는 가운데에 둔다.
        const offset = (height - (bottom - top)) / 2 - top;

        const output = document.createElement("canvas");
        output.width = EXPORT_WIDTH;
        output.height = Math.round(EXPORT_WIDTH * height);
        const ctx = output.getContext("2d");
        if (!ctx) return null;
        ctx.translate(0, offset * EXPORT_WIDTH);
        for (const stroke of strokes) {
          drawStroke(ctx, stroke, output.width);
        }
        return output.toDataURL("image/png");
      },
    }),
    [],
  );

  function handlePointerDown(event: ReactPointerEvent<HTMLCanvasElement>) {
    // 한 번에 한 획만 받는다 (펜을 쥔 손바닥이 닿아도 무시).
    if (activeRef.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const surface = getSurface();
    if (!surface) return;

    const canvas = event.currentTarget;
    try {
      // 획이 캔버스 밖으로 나가도 끊기지 않게 한다.
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // 포인터가 이미 떨어졌으면 실패할 수 있다. 캡처 없이도 그릴 수 있다.
    }
    const rect = canvas.getBoundingClientRect();
    const stroke: Stroke = {
      color,
      size,
      points: [toPoint(event.nativeEvent, rect)],
    };
    activeRef.current = { pointerId: event.pointerId, stroke };
    strokesRef.current.push(stroke);
    updateCount();
    drawStroke(surface.ctx, stroke, surface.width, 0, false);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLCanvasElement>) {
    const active = activeRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const surface = getSurface();
    if (!surface) return;

    const rect = event.currentTarget.getBoundingClientRect();
    const { stroke } = active;
    // 빠르게 그을 때 브라우저가 묶어서 전달한 중간 좌표까지 써서 선을 매끄럽게 한다.
    const coalesced = event.nativeEvent.getCoalescedEvents?.() ?? [];
    const samples = coalesced.length > 0 ? coalesced : [event.nativeEvent];
    for (const sample of samples) {
      const point = toPoint(sample, rect);
      const last = stroke.points[stroke.points.length - 1];
      const distance =
        Math.hypot(point.x - last.x, point.y - last.y) * rect.width;
      if (distance < MIN_DISTANCE) continue;
      stroke.points.push(point);
      drawStroke(
        surface.ctx,
        stroke,
        surface.width,
        stroke.points.length - 1,
        false,
      );
    }
  }

  function handlePointerEnd(event: ReactPointerEvent<HTMLCanvasElement>) {
    const active = activeRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    activeRef.current = null;
    const surface = getSurface();
    if (!surface) return;
    const { stroke } = active;
    // 마지막 점까지 남은 꼬리만 마무리한다.
    drawStroke(surface.ctx, stroke, surface.width, stroke.points.length, true);
  }

  function undo() {
    if (activeRef.current) return;
    strokesRef.current.pop();
    updateCount();
    redraw();
  }

  function clear() {
    activeRef.current = null;
    strokesRef.current = [];
    updateCount();
    redraw();
  }

  return (
    <div className="pad">
      <div className="pad-surface">
        <canvas
          ref={canvasRef}
          className="pad-canvas"
          aria-label="손글씨 입력 영역"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onContextMenu={(event) => event.preventDefault()}
        />
        {strokeCount === 0 && (
          <p className="pad-hint">
            <Icon name="pen" size={30} />
            손가락이나 펜으로 서명해 주세요
          </p>
        )}
      </div>
      <div className="pad-tools">
        <div className="pad-group" role="radiogroup" aria-label="펜 색상">
          {COLORS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={color === item.value}
              aria-label={item.name}
              className="swatch"
              style={{ backgroundColor: item.value }}
              onClick={() => setColor(item.value)}
            />
          ))}
        </div>
        <div className="pad-group" role="radiogroup" aria-label="펜 굵기">
          {SIZES.map((item) => (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={size === item.value}
              aria-label={item.name}
              className="nib"
              onClick={() => setSize(item.value)}
            >
              <span style={{ width: item.dot, height: item.dot }} />
            </button>
          ))}
        </div>
        <div className="pad-group pad-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={undo}
            disabled={strokeCount === 0}
            aria-label="되돌리기"
          >
            <Icon name="undo" size={20} />
            <span className="btn-label">되돌리기</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={clear}
            disabled={strokeCount === 0}
            aria-label="모두 지우기"
          >
            <Icon name="trash" size={20} />
            <span className="btn-label">모두 지우기</span>
          </button>
        </div>
      </div>
    </div>
  );
}
