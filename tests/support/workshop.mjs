import { FakeBook, loadScript } from "./fake-google.mjs";
export function workshop(rows = [["P01", "테스트", "파트너 · 멤버", "팀"]]) {
  const sheet = loadScript(
    new FakeBook(),
    new URL("../../apps-script/Workshop.js", import.meta.url),
  );
  sheet.book
    .getSheets()[0]
    .getRange(1, 1, rows.length + 1, 4)
    .setValues([["참가 ID", "이름", "구분", "소속·직책"], ...rows]);
  sheet.script.doGet();
  return sheet;
}
