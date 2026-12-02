// 네이버 지도(NCP Maps) MCP: POST /api/naver?naver_key=ClientID:ClientSecret[&kakao_key=카카오_REST_키]
// vercel.json rewrite → api/land.js?svc=naver (Vercel Hobby 함수 12개 한도).
// 실제 도로 기준 차량 소요시간·거리(Directions 5), 네이버 정적 지도 이미지(Static Map), 주소↔좌표(Geocoding).
const { createHandler, ToolError } = require("./core");

const BASE = "https://maps.apigw.ntruss.com";
const KAKAO = "https://dapi.kakao.com/v2/local";
let KAKAO_KEY = ""; // 요청마다 handler에서 채움

const locProps = {
  address: { type: "string", description: "출발지(사업지) 주소 또는 장소명. x·y를 주면 생략" },
  x: { type: "number", description: "출발지 경도(WGS84)" },
  y: { type: "number", description: "출발지 위도(WGS84)" },
};

const TOOLS = [
  {
    name: "naver_drive_table",
    description:
      "사업지에서 여러 목적지(역·업무지구·IC·비교단지 등)까지 네이버 길찾기(자동차) 기준 실제 도로거리·소요시간·통행료를 표로 만든다. 직선거리도 함께 보여준다.\n" +
      "입지 경쟁력 분석의 '주요 거점 접근성' 표에 쓴다. 소요시간은 조회 시점 교통상황 반영값이라 조회일시를 함께 적는다. 목적지는 주소·장소명 모두 가능(장소명은 카카오로 좌표 변환).",
    inputSchema: {
      type: "object",
      properties: {
        ...locProps,
        destinations: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "목적지 주소·장소명 목록" },
        option: { type: "string", enum: ["traoptimal", "trafast", "tracomfort", "traavoidtoll", "traavoidcaronly"], description: "경로 옵션. 기본 traoptimal(실시간 최적)" },
      },
      required: ["destinations"],
      additionalProperties: false,
    },
  },
  {
    name: "naver_static_map",
    description:
      "네이버 지도 정적 이미지를 받는다(기본 지도·위성·하이브리드·지형). 중심 위치와 줌 레벨을 주고, 마커를 여러 개 찍을 수 있다(마커 라벨은 영문·숫자 1글자).\n" +
      "보고서용 위치도 초안이나 사업지 위성사진 확인에 쓴다. 이미지는 네이버 지도 저작물이므로 보고서 사용 시 출처(네이버 지도)를 표기한다.",
    inputSchema: {
      type: "object",
      properties: {
        ...locProps,
        level: { type: "number", minimum: 6, maximum: 20, description: "줌 레벨, 기본 15(반경 1km 정도). 16이면 더 확대" },
        maptype: { type: "string", enum: ["basic", "satellite", "satellite_base", "terrain"], description: "기본 basic" },
        center_marker: { type: "boolean", description: "중심(사업지)에 빨간 마커를 찍을지, 기본 false(배경지도만). 위치 확인용이면 true" },
        width: { type: "number", minimum: 100, maximum: 1024, description: "가로 픽셀(최대 1024), 기본 1024" },
        height: { type: "number", minimum: 100, maximum: 1024, description: "세로 픽셀(최대 1024), 기본 768" },
        markers: {
          type: "array", maxItems: 20,
          items: {
            type: "object",
            properties: {
              place: { type: "string", description: "주소·장소명 (x·y 대신)" },
              x: { type: "number" }, y: { type: "number" },
              label: { type: "string", description: "영문·숫자 1글자" },
              color: { type: "string", description: "예: red, blue, green, orange, 0x2563eb" },
            },
            additionalProperties: false,
          },
          description: "추가 마커. 중심 마커는 center_marker=true일 때만 찍힌다",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "naver_geocode",
    description: "주소를 네이버 기준 좌표·도로명·지번으로 바꾸거나(query), 좌표를 법정동·도로명 주소로 바꾼다(x·y).",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, x: { type: "number" }, y: { type: "number" } },
      additionalProperties: false,
    },
  },
];

function splitKey(key) {
  const s = String(key).trim();
  const i = s.indexOf(":");
  if (i < 1) throw new ToolError("커넥터 주소의 naver_key 형식은 'ClientID:ClientSecret' 입니다 (콜론으로 구분).");
  return { id: s.slice(0, i), secret: s.slice(i + 1) };
}

async function ncp(path, params, key, raw = false) {
  const { id, secret } = splitKey(key);
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) v.forEach(x => qs.append(k, x));
    else if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  let res;
  try {
    res = await fetch(`${BASE}${path}?${qs}`, {
      headers: { "x-ncp-apigw-api-key-id": id, "x-ncp-apigw-api-key": secret, Referer: "https://ecos-mcp.vercel.app/" },
    });
  } catch (e) {
    throw new ToolError(`네이버 API 접속 실패: ${e.message}`);
  }
  if (raw && res.ok) return res;
  const text = await res.text();
  if (!res.ok) {
    let m = text.slice(0, 300);
    try { const j = JSON.parse(text); m = (j.error && (j.error.message || j.error.errorCode)) || j.message || m; } catch {}
    if (res.status === 401) throw new ToolError(`인증 실패(401): Client ID·Secret이 맞는지, 해당 API(Static Map·Geocoding·Directions 5)를 Application에 선택했는지 확인하세요 — ${m} [전달된 Client ID ${id.length}자(${/^[A-Za-z0-9]+$/.test(id) ? "영숫자" : "특수문자·공백 포함"}), Secret ${secret.length}자(${/^[A-Za-z0-9]+$/.test(secret) ? "영숫자" : "특수문자·공백 포함"})]`);
    if (res.status === 429) throw new ToolError("호출 한도 초과(429): 콘솔의 이용량 상한선을 확인하세요.");
    throw new ToolError(`네이버 API 오류(HTTP ${res.status}): ${m}`);
  }
  try { return JSON.parse(text); } catch { throw new ToolError(`응답을 해석할 수 없습니다: ${text.slice(0, 200)}`); }
}

async function kakaoFind(q) {
  if (!KAKAO_KEY) return null;
  const h = { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` } };
  try {
    let r = await fetch(`${KAKAO}/search/address.json?query=${encodeURIComponent(q)}&size=1`, h).then(r => r.json());
    let d = (r.documents || [])[0];
    if (d) return { x: +d.x, y: +d.y, label: d.address_name, how: "카카오 주소" };
    r = await fetch(`${KAKAO}/search/keyword.json?query=${encodeURIComponent(q)}&size=1`, h).then(r => r.json());
    d = (r.documents || [])[0];
    if (d) return { x: +d.x, y: +d.y, label: d.place_name, how: "카카오 장소" };
  } catch {}
  return null;
}

async function locate(q, key) {
  const m = String(q).match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) return { x: +m[1], y: +m[2], label: q, how: "좌표" };
  const g = await ncp("/map-geocode/v2/geocode", { query: q }, key);
  const a = (g.addresses || [])[0];
  if (a) return { x: +a.x, y: +a.y, label: a.roadAddress || a.jibunAddress, how: "네이버 주소" };
  const k = await kakaoFind(q);
  if (k) return k;
  throw new ToolError(`위치를 찾지 못했습니다: ${q}${KAKAO_KEY ? "" : " (장소명은 커넥터 주소에 &kakao_key=카카오키 를 붙이면 찾을 수 있음)"}`);
}

async function origin(args, key) {
  if (typeof args.x === "number" && typeof args.y === "number") return { x: args.x, y: args.y, label: `좌표(${args.x}, ${args.y})` };
  if (!args.address) throw new ToolError("출발지(사업지)가 없습니다. address 또는 x·y를 넣으세요.");
  return locate(args.address, key);
}

function haversine(x1, y1, x2, y2) {
  const R = 6371008.8, r = Math.PI / 180, dLat = (y2 - y1) * r, dLon = (x2 - x1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(y1 * r) * Math.cos(y2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const km = m => `${(m / 1000).toFixed(1)}km`;
const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");

async function run(name, args, key) {
  if (name === "naver_geocode") {
    if (typeof args.x === "number" && typeof args.y === "number") {
      const r = await ncp("/map-reversegeocode/v2/gc", { coords: `${args.x},${args.y}`, output: "json", orders: "legalcode,admcode,addr,roadaddr" }, key);
      const lines = (r.results || []).map(z => {
        const rg = z.region || {}, nm = [rg.area1, rg.area2, rg.area3, rg.area4].map(a => a && a.name).filter(Boolean).join(" ");
        const ld = z.land ? ` ${z.land.name || ""} ${z.land.number1 || ""}${z.land.number2 ? "-" + z.land.number2 : ""}` : "";
        return `${z.name}: ${nm}${ld}${z.code && z.code.id ? ` (${z.code.id})` : ""}`;
      });
      return [`## 좌표 (${args.x}, ${args.y})`, "", ...lines, "", "출처: 네이버 지도 Reverse Geocoding"].join("\n");
    }
    if (!args.query) throw new ToolError("query(주소) 또는 x·y를 넣으세요.");
    const g = await ncp("/map-geocode/v2/geocode", { query: args.query }, key);
    const rows = (g.addresses || []).slice(0, 10).map(a => [a.roadAddress || "-", a.jibunAddress || "-", a.x, a.y].join("\t"));
    if (!rows.length) return `'${args.query}' 결과 없음 (네이버 Geocoding은 주소만 찾음 — 장소명은 카카오 kakao_geocode 사용)`;
    return [`## '${args.query}' 주소 검색`, "", "도로명\t지번\t경도\t위도", ...rows, "", "출처: 네이버 지도 Geocoding"].join("\n");
  }

  if (name === "naver_drive_table") {
    const o = await origin(args, key);
    const option = args.option || "traoptimal";
    const rows = [];
    for (const q of args.destinations) {
      let d;
      try { d = await locate(q, key); } catch (e) { rows.push([q, "위치 못 찾음", "", "", "", "", ""].join("\t")); continue; }
      const r = await ncp("/map-direction/v1/driving", { start: `${o.x},${o.y}`, goal: `${d.x},${d.y}`, option }, key);
      const route = r.route && r.route[option] && r.route[option][0];
      const straight = km(haversine(o.x, o.y, d.x, d.y));
      if (!route) { rows.push([q, d.label, straight, "-", "-", "-", r.message || `경로 없음(code ${r.code})`].join("\t")); continue; }
      const s = route.summary;
      rows.push([q, d.label, straight, km(s.distance), `${Math.round(s.duration / 60000)}분`, s.tollFare ? `${s.tollFare.toLocaleString()}원` : "-", ""].join("\t"));
    }
    const optName = { traoptimal: "실시간 최적", trafast: "실시간 빠른길", tracomfort: "실시간 편한길", traavoidtoll: "무료우선", traavoidcaronly: "자동차전용도로 회피" }[option];
    return [`## 차량 접근성 (${optName})`, `출발: ${o.label} / 조회: ${kst()} (KST)`, "",
      "목적지\t찾은 위치\t직선거리\t도로거리\t소요시간\t통행료\t비고", ...rows, "",
      "주: 소요시간은 조회 시점 교통상황 기준이라 시간대에 따라 달라짐. 보고서에는 조회일시를 함께 표기. 출처: 네이버 지도 Directions 5"].join("\n");
  }

  if (name === "naver_static_map") {
    const o = await origin(args, key);
    const w = Math.round(args.width || 1024), h = Math.round(args.height || 768);
    const mk = args.center_marker !== true ? [] : [`type:d|size:mid|color:red|pos:${o.x} ${o.y}`];
    for (const m of args.markers || []) {
      const p = (typeof m.x === "number" && typeof m.y === "number") ? { x: m.x, y: m.y } : await locate(m.place, key);
      const L = m.label ? String(m.label).trim().toUpperCase().slice(0, 2) : "";
      const type = !L ? "d" : /^\d+$/.test(L) ? "n" : "a";
      mk.push(`type:${type}|size:mid|color:${m.color || "blue"}|pos:${p.x} ${p.y}${L ? `|label:${type === "a" ? L[0] : L}` : ""}`);
    }
    const res = await ncp("/map-static/v2/raster", {
      w, h, center: `${o.x},${o.y}`, level: Math.round(args.level || 15), maptype: args.maptype || "basic",
      format: "png", scale: 2, lang: "ko", markers: mk,
    }, key, true);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!/^image\//.test(res.headers.get("content-type") || "")) throw new ToolError(`이미지가 아닌 응답: ${buf.toString("utf8").slice(0, 200)}`);
    return {
      content: [
        { type: "image", data: buf.toString("base64"), mimeType: res.headers.get("content-type") },
        { type: "text", text: `네이버 정적 지도 ${w * 2}×${h * 2}px (scale 2), 중심: ${o.label}, 레벨 ${args.level || 15}, ${args.maptype || "basic"}. 출처 표기: 네이버 지도` },
      ],
    };
  }

  throw new ToolError(`알 수 없는 도구: ${name}`);
}

const inner = createHandler({
  serverInfo: { name: "naver-map-mcp", version: "1.0.0" },
  instructions:
    "네이버 지도(NCP Maps) 조회 서버. 사업지→주요 거점 실제 도로거리·차량 소요시간·통행료는 naver_drive_table, 네이버 지도 이미지(기본·위성)는 naver_static_map, 주소↔좌표는 naver_geocode. " +
    "반경 내 생활편의시설·장소 검색은 카카오 커넥터를 쓴다. 소요시간은 조회 시점 교통 반영값이므로 조회일시와 출처(네이버 지도)를 표기한다.",
  tools: TOOLS,
  keyParam: "naver_key",
  keyHeader: "X-Naver-Key",
  envVar: "NAVER_MAP_KEY",
  run,
});

module.exports = function (req, res) {
  const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
  KAKAO_KEY = q.kakao_key || process.env.KAKAO_REST_KEY || "";
  return inner(req, res);
};
module.exports._internal = { run, splitKey };
