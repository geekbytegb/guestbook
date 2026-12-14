import assert from "node:assert/strict";
import { test } from "node:test";
import { checkForUpdate } from "../src/update.ts";

const CURRENT = { name: "지금 버전" };
const NEXT = { name: "새 버전" };

/** 서비스 워커 등록 정보를 흉내 낸다. onUpdate 는 서버에 물어본 뒤의 상태를 정한다. */
function registration(onUpdate = () => {}) {
  const item = {
    active: CURRENT,
    installing: null,
    waiting: null,
    asked: 0,
    async update() {
      item.asked += 1;
      await onUpdate(item);
    },
  };
  return item;
}

const container = (item) => ({ getRegistration: async () => item });

test("서버에 새 버전이 없으면 latest", async () => {
  const item = registration();
  assert.equal(await checkForUpdate(container(item)), "latest");
  assert.equal(item.asked, 1);
});

test("새 버전을 내려받기 시작했으면 updated", async () => {
  const item = registration((reg) => {
    reg.installing = NEXT;
  });
  assert.equal(await checkForUpdate(container(item)), "updated");
});

test("새 버전이 적용을 기다리고 있어도 updated", async () => {
  const item = registration((reg) => {
    reg.waiting = NEXT;
  });
  assert.equal(await checkForUpdate(container(item)), "updated");
});

test("확인하는 사이에 벌써 새 버전으로 바뀌었어도 updated", async () => {
  const item = registration((reg) => {
    reg.active = NEXT;
  });
  assert.equal(await checkForUpdate(container(item)), "updated");
});

test("오프라인 캐시가 없는 환경이면 unavailable", async () => {
  assert.equal(await checkForUpdate(undefined), "unavailable");
  assert.equal(await checkForUpdate(container(undefined)), "unavailable");
});

test("인터넷에 연결되어 있지 않으면 오류를 그대로 던진다", async () => {
  const item = registration(() => {
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(
    () => checkForUpdate(container(item)),
    /Failed to fetch/,
  );
});
