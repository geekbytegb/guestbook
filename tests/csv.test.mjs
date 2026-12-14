import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../src/csv.ts";
import {
  fileStamp,
  formatClock,
  formatDateTime,
  formatDayClock,
  formatDuration,
  formatShortTime,
} from "../src/format.ts";

const MINUTE = 60_000;

function entry(overrides = {}) {
  return {
    id: "a1",
    createdAt: new Date(2026, 11, 13, 9, 5, 7).getTime(),
    checkedOutAt: null,
    name: "홍길동",
    affiliation: "Geek Byte",
    message: "안녕하세요",
    drawing: null,
    ...overrides,
  };
}

test("날짜 형식", () => {
  const date = new Date(2026, 0, 3, 4, 5, 6);
  assert.equal(formatDateTime(date.getTime()), "2026-01-03 04:05:06");
  assert.equal(fileStamp(date), "20260103-0405");
  assert.equal(formatShortTime(date.getTime()), "1월 3일 04:05");
  assert.equal(formatClock(date.getTime()), "04:05");
  assert.equal(formatDayClock(date.getTime()), "1월 3일 (토) 04:05");
});

test("formatDuration 은 머문 시간을 읽기 쉽게 적는다", () => {
  assert.equal(formatDuration(0), "1분 미만");
  assert.equal(formatDuration(59_999), "1분 미만");
  assert.equal(formatDuration(MINUTE), "1분");
  assert.equal(formatDuration(25 * MINUTE + 30_000), "25분");
  assert.equal(formatDuration(60 * MINUTE), "1시간");
  assert.equal(formatDuration(80 * MINUTE), "1시간 20분");
  assert.equal(formatDuration(26 * 60 * MINUTE), "26시간");
  assert.equal(formatDuration(-5000), "1분 미만");
});

test("toCsv 는 BOM·머리글을 붙이고 입장 순서대로 번호를 매긴다", () => {
  const later = entry({
    id: "b2",
    name: "김철수",
    createdAt: new Date(2026, 11, 13, 10, 0, 0).getTime(),
    checkedOutAt: new Date(2026, 11, 13, 11, 20, 29).getTime(),
    drawing: "data:image/png;base64,AAAA",
  });
  const csv = toCsv([later, entry()]); // 화면 순서(최신 먼저)로 넘겨도
  assert.ok(csv.startsWith("\uFEFF"));
  assert.deepEqual(csv.slice(1).split("\r\n"), [
    '"번호","입장일시","퇴장일시","머문 시간(분)","이름","소속","한마디","손글씨"',
    // 아직 안에 있는 사람은 퇴장일시·머문 시간이 비어 있다
    '"1","2026-12-13 09:05:07","","","홍길동","Geek Byte","안녕하세요","없음"',
    '"2","2026-12-13 10:00:00","2026-12-13 11:20:29","80","김철수","Geek Byte","안녕하세요","있음"',
    "",
  ]);
});

test("toCsv 는 따옴표·쉼표·줄바꿈을 안전하게 감싼다", () => {
  const csv = toCsv([entry({ message: '그는 "좋아요", 라고\n말했다' })]);
  assert.ok(csv.includes('"그는 ""좋아요"", 라고\n말했다"'));
});

test("toCsv 는 엑셀 수식으로 실행될 수 있는 값을 문자로 고정한다", () => {
  const csv = toCsv([
    entry({
      name: "=HYPERLINK(1)",
      affiliation: "+82",
      message: "@cmd",
    }),
  ]);
  assert.ok(csv.includes(`"'=HYPERLINK(1)","'+82","'@cmd"`));
});
