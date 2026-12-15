// 누르는 소리와 입장·퇴장 완료 소리.
// 소리 파일을 쓰지 않고 브라우저의 Web Audio 로 그 자리에서 만든다. 그래서 내려받을 것이 없고 오프라인에서도 난다.
// 음량은 태블릿의 미디어 음량을 따른다. iPad 는 무음 스위치가 켜져 있으면 소리가 나지 않는다.

export type Sound =
  /** 버튼을 눌렀다. */
  | "tap"
  /** PIN 숫자를 눌렀다. */
  | "key"
  /** 입장을 마쳤다. */
  | "in"
  /** 퇴장을 마쳤다. */
  | "out"
  /** PIN 이 틀렸다. */
  | "error";

interface Note {
  /** 시작 주파수(Hz). */
  from: number;
  /** 끝 주파수. 없으면 높이가 변하지 않는다. */
  to?: number;
  /** 소리가 나기 시작하는 때(초)와 길이(초). */
  at: number;
  length: number;
  /** 크기 (0–1). */
  level: number;
  wave?: OscillatorType;
}

const SOUNDS: Record<Sound, Note[]> = {
  // 짧게 내려가는 "톡"
  tap: [{ from: 740, to: 520, at: 0, length: 0.07, level: 0.5 }],
  key: [{ from: 980, to: 780, at: 0, length: 0.055, level: 0.4 }],
  // 올라가는 세 음
  in: [
    { from: 659.25, at: 0, length: 0.32, level: 0.45 },
    { from: 880, at: 0.09, length: 0.32, level: 0.45 },
    { from: 1318.5, at: 0.18, length: 0.5, level: 0.4 },
  ],
  // 내려가는 두 음
  out: [
    { from: 880, at: 0, length: 0.3, level: 0.45 },
    { from: 659.25, at: 0.11, length: 0.45, level: 0.45 },
  ],
  // 낮고 둔한 두 번
  error: [
    { from: 233, to: 196, at: 0, length: 0.11, level: 0.5, wave: "triangle" },
    {
      from: 233,
      to: 185,
      at: 0.13,
      length: 0.16,
      level: 0.5,
      wave: "triangle",
    },
  ],
};

/** 전체 크기. 좁은 행사장에서 거슬리지 않을 만큼만. */
const MASTER_LEVEL = 0.5;
/** 브라우저가 소리를 허락하기까지 이보다 오래 걸렸으면, 뒤늦게 내지 않고 버린다. */
const LATE_MS = 150;

let enabled = true;
let context: AudioContext | null = null;
let master: GainNode | null = null;

/** 소리를 켜거나 끈다. (관리자 화면의 설정) */
export function setSoundEnabled(on: boolean): void {
  enabled = on;
}

/** 소리를 낼 통로. 처음 쓸 때 만든다. (브라우저는 사용자가 화면을 누르기 전에는 소리를 허락하지 않는다.) */
function audio(): AudioContext | null {
  if (context) return context;
  const Ctor =
    window.AudioContext ??
    (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    context = new Ctor();
  } catch {
    return null;
  }
  master = context.createGain();
  master.gain.value = MASTER_LEVEL;
  master.connect(context.destination);
  return context;
}

function schedule(ctx: AudioContext, output: GainNode, notes: Note[]): void {
  const now = ctx.currentTime;
  for (const note of notes) {
    const start = now + note.at;
    const end = start + note.length;
    const oscillator = ctx.createOscillator();
    oscillator.type = note.wave ?? "sine";
    oscillator.frequency.setValueAtTime(note.from, start);
    if (note.to !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(note.to, end);
    }
    // 딱 끊기면 "틱" 하는 잡음이 난다. 아주 짧게 키웠다가 부드럽게 줄인다.
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(note.level, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(gain);
    gain.connect(output);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
  }
}

export function playSound(name: Sound): void {
  if (!enabled) return;
  const ctx = audio();
  const output = master;
  if (!ctx || !output) return;
  if (ctx.state === "running") {
    schedule(ctx, output, SOUNDS[name]);
    return;
  }
  // 아직 소리가 허락되지 않았다(첫 터치이거나, 화면이 꺼졌다 켜졌다). 바로 허락되면 내고,
  // 한참 뒤에야 허락되면 그때 엉뚱하게 울리지 않도록 버린다.
  const asked = Date.now();
  ctx.resume().then(
    () => {
      if (enabled && Date.now() - asked <= LATE_MS) {
        schedule(ctx, output, SOUNDS[name]);
      }
    },
    () => {},
  );
}

/** 눌렀을 때 소리를 내는 것들. */
const PRESSABLE = 'button, [role="radio"], label.toggle';
/**
 * 소리를 내지 않는 것: 누를 수 없는 버튼, 그리고 첫 화면의 로고.
 * (로고는 길게 누르면 관리자 화면이 열리는 숨은 입구라서, 버튼이라는 티를 내지 않는다.)
 */
const SILENT = ':disabled, [aria-disabled="true"], .home-logo';

function soundOf(target: EventTarget | null): Sound | null {
  if (!(target instanceof Element)) return null;
  const pressed = target.closest(PRESSABLE);
  if (!pressed || pressed.matches(SILENT)) return null;
  return pressed.classList.contains("pin-key") ? "key" : "tap";
}

/**
 * 화면의 버튼을 누를 때마다 소리가 나게 한다. 돌려주는 함수를 부르면 그만둔다.
 * 버튼마다 따로 달지 않고 문서 전체에서 한 번에 듣는다. 새로 만드는 버튼도 따로 손댈 것이 없다.
 */
export function installPressSounds(): () => void {
  // 손가락이 닿는 순간에 낸다. (뗄 때 내면 한 박자 늦게 들린다.)
  const onDown = (event: PointerEvent) => {
    const sound = soundOf(event.target);
    if (sound) playSound(sound);
  };
  // iPad 는 손가락을 뗄 때에야 소리를 허락한다. 그때 통로를 열어 두어, 다음 터치부터 바로 나게 한다.
  const unlock = () => {
    if (!enabled) return;
    const ctx = audio();
    if (ctx && ctx.state !== "running") void ctx.resume().catch(() => {});
  };
  document.addEventListener("pointerdown", onDown, true);
  document.addEventListener("touchend", unlock, true);
  document.addEventListener("click", unlock, true);
  return () => {
    document.removeEventListener("pointerdown", onDown, true);
    document.removeEventListener("touchend", unlock, true);
    document.removeEventListener("click", unlock, true);
  };
}
