import { cleanLine } from "./entries.ts";
import { MAX_PIN_ITERATIONS, MIN_PIN_ITERATIONS } from "./pin.ts";
import { normalizeCode } from "./sync/code.ts";
import type { PinRecord, Settings } from "./types.ts";

const STORAGE_KEY = "geekbyte-guestbook:settings";
const HEX = /^[0-9a-f]{16,128}$/;

export const SETTINGS_LIMITS = { title: 40, subtitle: 80 } as const;

export const DEFAULT_SETTINGS: Settings = {
  title: "2026 Geek Byte 워크숍",
  subtitle: "방문해 주셔서 감사합니다. 방문록을 남겨 주세요.",
  showWall: true,
  // 여러 사람이 보는 화면이므로 이름은 기본으로 일부를 가린다.
  maskNames: true,
  showAffiliation: true,
  sound: true,
  pin: null,
  lastBackupAt: null,
  syncCode: null,
};

function parsePin(raw: unknown): PinRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { salt, hash, iterations } = raw as Record<string, unknown>;
  if (typeof salt !== "string" || typeof hash !== "string") return null;
  // salt 는 바이트로 되돌려 쓰므로 짝수 글자여야 한다.
  if (!HEX.test(salt) || !HEX.test(hash) || salt.length % 2 !== 0) return null;
  // 예전 버전에서 정한 PIN 에는 반복 횟수가 없다.
  if (iterations === undefined) return { salt, hash };
  if (
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations < MIN_PIN_ITERATIONS ||
    iterations > MAX_PIN_ITERATIONS
  ) {
    return null;
  }
  return { salt, hash, iterations };
}

function flag(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

function parseTimestamp(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? raw
    : null;
}

/** 저장된 값이 깨졌거나 일부만 있어도 항상 쓸 수 있는 설정을 돌려준다. */
export function sanitizeSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_SETTINGS };
  const data = raw as Record<string, unknown>;
  const title =
    typeof data.title === "string"
      ? cleanLine(data.title, SETTINGS_LIMITS.title)
      : "";
  const subtitle =
    typeof data.subtitle === "string"
      ? cleanLine(data.subtitle, SETTINGS_LIMITS.subtitle)
      : DEFAULT_SETTINGS.subtitle;
  return {
    title: title || DEFAULT_SETTINGS.title,
    subtitle,
    showWall: flag(data.showWall, DEFAULT_SETTINGS.showWall),
    maskNames: flag(data.maskNames, DEFAULT_SETTINGS.maskNames),
    showAffiliation: flag(
      data.showAffiliation,
      DEFAULT_SETTINGS.showAffiliation,
    ),
    sound: flag(data.sound, DEFAULT_SETTINGS.sound),
    pin: parsePin(data.pin),
    lastBackupAt: parseTimestamp(data.lastBackupAt),
    syncCode: normalizeCode(data.syncCode),
  };
}

export function loadSettings(): Settings {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return sanitizeSettings(stored ? JSON.parse(stored) : null);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}
