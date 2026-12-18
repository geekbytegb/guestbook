import test from "node:test";
import assert from "node:assert/strict";
import { workshop } from "./support/workshop.mjs";
import { randomBytes } from "node:crypto";
const png = "data:image/png;base64,iVBORw0KGgo" + "a".repeat(120000);
function setup() {
  const sheet = workshop();
  function api(role) {
    const password = sheet.properties.get(role.toUpperCase() + "_PASSWORD");
    const { token } = sheet.call({ v: 2, op: "login", role, password });
    assert.ok(token);
    return (op = "read", args = {}) =>
      sheet.call({ v: 2, op, role, token, ...args });
  }
  const kiosk = api("kiosk"),
    admin = api("admin");
  const sign = (action, last = 0, extra = {}) =>
    kiosk("sign", {
      id: "P01",
      png,
      action,
      last,
      key: randomBytes(16).toString("hex"),
      ...extra,
    });
  return { sheet, kiosk, admin, sign, api };
}
test("관리자와 키오스크 권한 분리, 세션 복원 및 비밀번호 교체", () => {
  const { sheet, kiosk, admin } = setup();
  assert.deepEqual(kiosk().people[0].roles, ["파트너", "멤버"]);
  assert.deepEqual(
    sheet.call({
      v: 2,
      op: "login",
      role: "admin",
      password: sheet.properties.get("KIOSK_PASSWORD"),
    }),
    { ok: false, error: "password" },
  );
  assert.equal(
    kiosk("configure", { meal: "lunch", value: true }).error,
    "denied",
  );
  assert.equal(kiosk("read", { role: "admin" }).error, "expired");
  assert.equal(kiosk("signature").error, "denied");
  assert.equal(kiosk().events, undefined);
  assert.ok(admin("logout").ok);
  assert.equal(admin().error, "expired");
  sheet.properties.set("KIOSK_PASSWORD", "rotated");
  assert.equal(kiosk().error, "expired");
});
test("입장, 외출, 복귀, 퇴장, 재입장과 서명 보존", () => {
  const { admin, sign, sheet } = setup();
  assert.equal(sign("enter", 0, { png: "" }).error, "signature");
  assert.equal(sign("back").error, "stale");
  let last = 0;
  for (const action of [
    "enter",
    "leave",
    "back",
    "leave",
    "back",
    "exit",
    "enter",
  ]) {
    const answer = sign(action, last);
    assert.ok(answer.ok);
    last = answer.people[0].last;
  }
  assert.equal(sign("leave", 0).error, "stale");
  const history = admin().events;
  assert.equal(history.length, 7);
  assert.equal(admin("signature", { key: history[0].key }).png, png);
  assert.equal(sheet.book.getSheetByName("출석부").cell(2, 7), "입장 중");
  assert.equal(sheet.book.formulas.length, 0);
});
test("식사별 신청과 배식, 두 기기의 중복 수령 차단 및 재전송", () => {
  const { sheet, kiosk, admin, sign, api } = setup();
  const kiosk2 = api("kiosk");
  for (const meal of ["lunch", "dinner"]) {
    const set = (value, id) => admin("configure", { meal, value, id });
    assert.equal(sign(meal).error, "unregistered");
    assert.ok(set(true, "P01").ok);
    assert.equal(sign(meal).error, "closed");
    assert.ok(set(true).ok);
    assert.ok(kiosk().open[meal]);
    const key = randomBytes(16).toString("hex");
    sheet.lock.held = true;
    assert.equal(sign(meal).error, "busy");
    sheet.lock.held = false;
    assert.ok(sign(meal, 0, { key }).ok);
    assert.ok(sign(meal, 0, { key }).ok);
    assert.equal(
      kiosk2("sign", {
        action: meal,
        id: "P01",
        png,
        key: randomBytes(16).toString("hex"),
      }).error,
      "received",
    );
    assert.ok(set(false).ok);
    assert.ok(set(true).ok);
    assert.equal(set(false, "P01").error, "received");
    assert.equal(sign(meal).error, "received");
  }
  assert.equal(admin().events.length, 2);
});
