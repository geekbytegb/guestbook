import assert from "node:assert/strict";
import { test } from "node:test";
import { createEntry, withCheckout } from "../src/entries.ts";
import { formatBytes } from "../src/format.ts";
import {
  countUnsaved,
  maskName,
  publicAffiliation,
  publicName,
} from "../src/privacy.ts";

const DRAFT = { name: "홍길동", affiliation: "", message: "", drawing: null };

function entry(overrides = {}) {
  return {
    id: "a1",
    createdAt: 1000,
    name: "홍길동",
    affiliation: "Geek Byte",
    message: "",
    drawing: null,
    ...overrides,
  };
}

test("maskName 은 첫 글자와 끝 글자만 남긴다", () => {
  assert.equal(maskName("홍길동"), "홍*동");
  assert.equal(maskName("남궁민수"), "남**수");
  assert.equal(maskName("Alexander"), "A*******r");
});

test("maskName 은 짧은 이름도 그대로 드러내지 않는다", () => {
  assert.equal(maskName("김철"), "김*");
  assert.equal(maskName("김"), "*");
  assert.equal(maskName(""), "");
  assert.equal(maskName("   "), "");
});

test("maskName 은 띄어쓰기를 유지하고 이모지를 반으로 자르지 않는다", () => {
  assert.equal(maskName("Jane Doe"), "J*** **e");
  assert.equal(maskName("  홍길동  "), "홍*동");
  assert.equal(maskName("😀길😀"), "😀*😀");
});

test("가린 이름에는 가운데 글자가 남지 않는다", () => {
  for (const name of ["홍길동", "남궁민수", "Geek Byte", "ab", "x"]) {
    const masked = maskName(name);
    const middle = Array.from(name).slice(1, -1);
    for (const char of middle) {
      if (char !== " ") assert.equal(masked.slice(1, -1).includes(char), false);
    }
    assert.equal(Array.from(masked).length, Array.from(name).length);
  }
});

test("publicName · publicAffiliation 은 설정에 따라 가린다", () => {
  const item = entry();
  const hidden = { maskNames: true, showAffiliation: false };
  const shown = { maskNames: false, showAffiliation: true };
  assert.equal(publicName(item, hidden), "홍*동");
  assert.equal(publicAffiliation(item, hidden), "");
  assert.equal(publicName(item, shown), "홍길동");
  assert.equal(publicAffiliation(item, shown), "Geek Byte");
});

test("countUnsaved 는 마지막 백업 뒤에 생긴 기록만 센다", () => {
  const entries = [
    createEntry(DRAFT, 100, "1"),
    createEntry(DRAFT, 200, "2"),
    createEntry(DRAFT, 300, "3"),
  ];
  assert.equal(countUnsaved(entries, null), 3);
  assert.equal(countUnsaved(entries, 200), 1);
  assert.equal(countUnsaved(entries, 300), 0);
  assert.equal(countUnsaved([], null), 0);
});

test("countUnsaved 는 백업한 뒤에 퇴장하거나 퇴장을 취소한 기록도 센다", () => {
  const BACKUP = 200;
  const before = withCheckout(createEntry(DRAFT, 100, "1"), 150, 150);
  const inside = createEntry(DRAFT, 130, "3");
  assert.equal(countUnsaved([before, inside], BACKUP), 0);

  // 백업 뒤에 퇴장했다: 백업 파일에는 아직 "입장 중"으로 남아 있다.
  const after = withCheckout(inside, 400, 400);
  assert.equal(countUnsaved([before, after], BACKUP), 1);

  // 백업 뒤에 퇴장을 취소했다: 백업 파일에는 아직 "퇴장"으로 남아 있다.
  const undone = withCheckout(before, null, 450);
  assert.equal(countUnsaved([undone, inside], BACKUP), 1);

  // 다시 백업하면 모두 반영된다.
  assert.equal(countUnsaved([undone, after], 500), 0);
});

test("formatBytes", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(250 * 1024), "250 KB");
  assert.equal(formatBytes(2.3 * 1024 * 1024), "2.3 MB");
  assert.equal(formatBytes(5 * 1024 ** 3), "5.0 GB");
});
