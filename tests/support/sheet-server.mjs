// 구글 없이 시트 연결을 시험하는 로컬 서버. (npm run dev:sheet)
// 시트에 붙이는 스크립트(apps-script/Code.js)를 가짜 구글 서비스 위에서 그대로 돌린다.
// 기록은 메모리에만 있고, 서버를 끄면 사라진다.
//
//   POST /macros/s/dev/exec   태블릿의 요청. Apps Script 처럼 대답이 놓인 주소로 넘겨 준다(302).
//   GET  /table               지금 표의 내용 (눈으로 확인하는 용도)
//
// 쓰는 법: 여기서 알려 주는 주소를 .env.local 의 VITE_SHEET_ENDPOINT 에 넣고 앱을 실행한 뒤,
// 관리자 → 시트 연결에 아래 연결 키를 넣는다.

import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { workshop } from "./workshop.mjs";
import { loadScript } from "./fake-google.mjs";

const port = Number(process.argv[2]) || 8787;
const isWorkshop = process.argv.includes("--workshop");
const sheet = isWorkshop ? workshop() : loadScript();
const code = isWorkshop ? "" : sheet.issueKey();
/** 302 로 넘겨 준 뒤 한 번 읽어 갈 대답. */
const answers = new Map();
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store",
};

function tableText() {
  const table = sheet.book.getSheetByName(isWorkshop ? "출석부" : "방문록");
  const rows = [table.getRange(1, 1, 1, 9).getValues()[0], ...table.rows(9)];
  return rows
    .map((row) =>
      row
        .map((value) =>
          value instanceof Date
            ? value.toISOString()
            : String(value).replace(/\s+/g, " "),
        )
        .join("\t"),
    )
    .join("\n");
}

createServer((request, response) => {
  const url = new URL(request.url, `http://127.0.0.1:${port}`);
  if (request.method === "POST" && url.pathname === "/macros/s/dev/exec") {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const id = randomUUID();
      answers.set(
        id,
        JSON.stringify(sheet.post(Buffer.concat(chunks).toString("utf8"))),
      );
      response.writeHead(302, { ...CORS, Location: `/macros/echo?id=${id}` });
      response.end();
    });
    return;
  }
  if (request.method === "GET" && url.pathname === "/macros/echo") {
    const id = url.searchParams.get("id");
    const answer = answers.get(id);
    answers.delete(id);
    response.writeHead(answer ? 200 : 404, {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8",
    });
    response.end(answer ?? "{}");
    return;
  }
  if (request.method === "GET" && url.pathname === "/table") {
    response.writeHead(200, {
      ...CORS,
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end(tableText());
    return;
  }
  // Apps Script 는 사전 확인 요청(OPTIONS)에 답하지 않는다. 여기서도 받지 않는다.
  response.writeHead(405, CORS);
  response.end();
}).listen(port, "127.0.0.1", () => {
  console.log(`시트 주소  http://127.0.0.1:${port}/macros/s/dev/exec`);
  if (isWorkshop) {
    console.log(
      "로컬 시험용 키오스크 및 관리자 비밀번호",
      sheet.properties.get("KIOSK_PASSWORD"),
      sheet.properties.get("ADMIN_PASSWORD"),
    );
    return;
  }
  console.log(`표 보기    http://127.0.0.1:${port}/table`);
  console.log(
    `연결 키    ${sheet.script.codeLines(code).join("\n           ")}`,
  );
});
