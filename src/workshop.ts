import { post } from "./sync/client.ts";
import { sheetEndpoint } from "./sync/config.ts";

export const meals = ["lunch", "dinner"] as const;
export const mealLabel = { lunch: "점심", dinner: "저녁" };
export const actions = {
  enter: "입장",
  leave: "외출",
  back: "복귀",
  exit: "퇴장",
  lunch: "점심 수령",
  dinner: "저녁 수령",
};
export type Meal = (typeof meals)[number];
export type Action = keyof typeof actions;
export type Role = "admin" | "kiosk";
export interface Person {
  id: string;
  name: string;
  roles: string[];
  org: string;
  status: "미입장" | "입장 중" | "외출 중" | "퇴장";
  last: number;
  applied: Record<Meal, boolean>;
  received: Record<Meal, number>;
}
export interface Signed {
  id: string;
  key: string;
  action: Action;
  at: number;
}
export interface View {
  open: Record<Meal, boolean>;
  people: Person[];
  events?: Signed[];
}
export type Reply = Partial<View> & {
  ok: boolean;
  token?: string;
  error?: string;
  png?: string;
};
export const transitions: Record<Person["status"], Action[]> = {
  미입장: ["enter"],
  "입장 중": ["leave", "exit"],
  "외출 중": ["back", "exit"],
  퇴장: ["enter"],
};
export const errors: Record<string, string> = {
  limited: "잠시 후 다시 시도해 주세요. 비밀번호를 여러 번 잘못 입력했습니다.",
  password: "비밀번호가 일치하지 않습니다.",
  expired: "인증이 만료되었습니다. 다시 로그인해 주세요.",
  setup: "운영자에게 출석부 연결 설정을 확인해 달라고 요청해 주세요.",
  busy: "다른 기기에서 저장 중입니다. 잠시 후 다시 시도해 주세요.",
  received: "이미 수령 하셨습니다.",
  unregistered: "신청 내역이 없습니다. 운영진에게 문의해 주세요.",
  closed: "지금은 배식 시간이 아닙니다.",
  missing: "이미 취소되었거나 삭제된 기록입니다.",
  dependent:
    "이후 출입 기록과 순서가 맞지 않습니다. 더 최근의 출입 서명을 먼저 확인해 주세요.",
  undoExpired:
    "바로 취소할 수 있는 시간이 지났습니다. 관리자에게 요청해 주세요.",
  stale: "다른 기기에서 출입 기록이 변경되었습니다. 다시 선택해 주세요.",
  signature: "서명을 지우고 다시 작성해 주세요.",
  large: "서명이 너무 큽니다. 지우고 간단하게 다시 서명해 주세요.",
  network: "시트 응답을 확인할 수 없습니다. 연결 후 다시 시도해 주세요.",
  error: "처리 결과를 확인하지 못했습니다. 다시 시도해 주세요.",
};
export function time(at: number) {
  return new Date(at + 9 * 3600000).toISOString().slice(11, 16);
}
export function requestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
export async function request(
  role: Role,
  token: string,
  op: string,
  body: object = {},
): Promise<Reply> {
  if (!sheetEndpoint) return { ok: false, error: "setup" };
  try {
    const data = (await post(
      JSON.stringify({ ...body, role, token, op, v: 2 }),
    )) as Reply;
    if (
      typeof data?.ok !== "boolean" ||
      (data.ok &&
        op !== "logout" &&
        op !== "signature" &&
        (!Array.isArray(data.people) || !data.open))
    )
      throw Error();
    return data;
  } catch {
    return { ok: false, error: "network" };
  }
}
