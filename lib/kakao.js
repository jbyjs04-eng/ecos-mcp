// 카카오 로컬(주소·좌표·장소) MCP: POST /api/kakao?kakao_key=카카오_REST_API_키
// 사업타당성 검토의 입지 분석(반경 내 생활편의시설), 비교사례 단지 위치·거리 산정에 쓴다.
const { createHandler, ToolError } = require("./core");

const BASE = "https://dapi.kakao.com/v2/local";

const CATEGORIES = {
  MT1: "대형마트", CS2: "편의점", PS3: "어린이집·유치원", SC4: "학교", AC5: "학원",
  PK6: "주차장", OL7: "주유소·충전소", SW8: "지하철역", BK9: "은행", CT1: "문화시설",
  AG2: "중개업소", PO3: "공공기관", AT4: "관광명소", AD5: "숙박", FD6: "음식점",
  CE7: "카페", HP8: "병원", PM9: "약국",
};
const ALIASES = {
  "지하철": "SW8", "역": "SW8", "전철": "SW8", "학교": "SC4", "초등학교": "SC4", "중학교": "SC4", "고등학교": "SC4",
  "학원": "AC5", "마트": "MT1", "대형마트": "MT1", "편의점": "CS2", "병원": "HP8", "약국": "PM9", "은행": "BK9",
  "공공기관": "PO3", "관공서": "PO3", "어린이집": "PS3", "유치원": "PS3", "문화시설": "CT1", "주차장": "PK6",
  "주유소": "OL7", "중개업소": "AG2", "부동산": "AG2", "음식점": "FD6", "카페": "CE7", "숙박": "AD5", "관광명소": "AT4",
};
// 개수에서 뺄 항목: 은행의 ATM, 병원의 동물병원
const EXCLUDE = { BK9: { re: /ATM|atm|365|자동화기기/, label: "ATM" }, HP8: { re: /동물병원|반려동물/, label: "동물병원" } };
const DEFAULT_SET = ["SW8", "SC4", "AC5", "MT1", "HP8", "PO3", "BK9", "PS3"];
const CAT_LIST = Object.entries(CATEGORIES).map(([k, v]) => `${k}=${v}`).join(", ");

const centerProps = {
  address: { type: "string", description: "기준 위치 주소 또는 장소명(예: '수원시 팔달구 교동 111-3', '두산위브 더센트럴 수원'). x·y를 주면 생략" },
  x: { type: "number", description: "기준 경도(longitude, WGS84)" },
  y: { type: "number", description: "기준 위도(latitude, WGS84)" },
};

const TOOLS = [
  {
    name: "kakao_geocode",
    description:
      "주소·장소명을 좌표(WGS84 경도 x, 위도 y)와 도로명·지번주소, 법정동·행정동, 법정동코드로 바꾼다. 주소 검색 결과가 없으면 장소명(키워드)으로 다시 찾는다. 여러 건을 한 번에 넣을 수 있다.\n" +
      "사업지·비교사례 단지의 좌표를 잡고, 법정동코드로 실거래가·건축물대장 조회를 잇는 데 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        queries: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 30, description: "주소 또는 장소명 목록" },
      },
      required: ["queries"],
      additionalProperties: false,
    },
  },
  {
    name: "kakao_nearby_facilities",
    description:
      "기준 위치 반경 안의 생활편의시설을 카테고리별로 센다(개수 + 가까운 순 목록·직선거리). 입지 경쟁력 분석의 '반경 ○km 내 교통·교육·생활 인프라' 표를 만든다.\n" +
      `카테고리 코드: ${CAT_LIST}. 생략하면 지하철역·학교·학원·대형마트·병원·공공기관·은행·어린이집을 본다. 학교는 초·중·고·대학으로 나눠 센다.`,
    inputSchema: {
      type: "object",
      properties: {
        ...centerProps,
        radius: { type: "number", minimum: 100, maximum: 20000, description: "반경(m), 기본 1000" },
        categories: { type: "array", items: { type: "string" }, description: "카테고리 코드 또는 이름(예: SW8, '학교', '대형마트')" },
        list_per_category: { type: "number", minimum: 0, maximum: 45, description: "카테고리별로 보여줄 가까운 시설 수, 기본 5 (개수는 항상 전체)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "kakao_place_search",
    description:
      "키워드로 장소를 찾는다. 기준 위치를 주면 그 반경 안에서 가까운 순으로 직선거리와 함께 준다. 예: 사업지 반경 3km 안 '아파트'·'자이'·'푸르지오' 단지, '초등학교', 'OO역'.\n" +
      "가격경쟁력 분석의 비교사례 단지 후보 찾기와 위치 표시에 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "검색어" },
        ...centerProps,
        radius: { type: "number", minimum: 100, maximum: 20000, description: "반경(m). 기준 위치를 주면 기본 3000" },
        category: { type: "string", description: "카테고리로 좁히기(코드 또는 이름, 선택)" },
        max_results: { type: "number", minimum: 1, maximum: 45, description: "최대 결과 수, 기본 15" },
      },
      required: ["keyword"],
      additionalProperties: false,
    },
  },
  {
    name: "kakao_distance_table",
    description:
      "사업지(기준 위치)에서 여러 목적지(업무지구·역·비교 단지 등)까지의 직선거리와 방위를 표로 만든다. 목적지는 주소·장소명으로 넣는다.\n" +
      "예: 사업지 → 강남역·광화문·수원역·비교단지 3곳. 직선거리라 실제 이동거리·시간과 다르다는 점을 보고서에 함께 적는다.",
    inputSchema: {
      type: "object",
      properties: {
        ...centerProps,
        destinations: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 30, description: "목적지 주소·장소명 목록" },
      },
      required: ["destinations"],
      additionalProperties: false,
    },
  },
  {
    name: "kakao_coord_info",
    description: "좌표(경도 x, 위도 y)를 도로명·지번주소와 법정동·행정동(코드 포함)으로 바꾼다.",
    inputSchema: {
      type: "object",
      properties: { x: { type: "number" }, y: { type: "number" } },
      required: ["x", "y"],
      additionalProperties: false,
    },
  },
];

// ---------- 공통 ----------
async function kakao(path, params, key) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  let res;
  try {
    res = await fetch(`${BASE}/${path}?${qs}`, { headers: { Authorization: `KakaoAK ${String(key).trim()}`, Accept: "application/json" } });
  } catch (e) {
    throw new ToolError(`카카오 API 접속 실패: ${e.message}`);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new ToolError(`응답을 해석할 수 없습니다 (HTTP ${res.status}): ${text.slice(0, 200)}`); }
  if (!res.ok) {
    const m = data.message || data.msg || text.slice(0, 200);
    if (res.status === 401) throw new ToolError(`인증 실패(401): REST API 키가 맞는지 확인하세요 — ${m}`);
    if (res.status === 403) throw new ToolError(`권한 없음(403): 카카오 디벨로퍼스 앱 → 제품 설정 → 카카오맵 '사용 설정'이 ON인지 확인하세요 — ${m}`);
    if (res.status === 429) throw new ToolError("호출 한도 초과(429): 일간 쿼터를 넘었습니다. 내일 다시 시도하세요.");
    throw new ToolError(`카카오 API 오류(HTTP ${res.status}): ${m}`);
  }
  return data;
}

const round = (n, d = 0) => Math.round(n * 10 ** d) / 10 ** d;
function haversine(x1, y1, x2, y2) {
  const R = 6371008.8, r = Math.PI / 180;
  const dLat = (y2 - y1) * r, dLon = (x2 - x1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(y1 * r) * Math.cos(y2 * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function bearing(x1, y1, x2, y2) {
  const r = Math.PI / 180;
  const t = Math.atan2(Math.sin((x2 - x1) * r) * Math.cos(y2 * r),
    Math.cos(y1 * r) * Math.sin(y2 * r) - Math.sin(y1 * r) * Math.cos(y2 * r) * Math.cos((x2 - x1) * r));
  const deg = (t / r + 360) % 360;
  return ["북", "북동", "동", "남동", "남", "남서", "서", "북서"][Math.round(deg / 45) % 8];
}
const fmtDist = m => (m >= 1000 ? `${round(m / 1000, 2)}km` : `${Math.round(m)}m`);
const walk = m => `${Math.max(1, Math.round(m / 80))}분`;

function catCode(s) {
  const t = String(s).trim();
  const up = t.toUpperCase();
  if (CATEGORIES[up]) return up;
  if (ALIASES[t]) return ALIASES[t];
  const hit = Object.entries(CATEGORIES).find(([, v]) => v.includes(t) || t.includes(v));
  if (hit) return hit[0];
  throw new ToolError(`알 수 없는 카테고리: ${s}. 사용 가능: ${CAT_LIST}`);
}

async function geocodeOne(q, key) {
  const a = await kakao("search/address.json", { query: q, size: 1 }, key);
  const d = (a.documents || [])[0];
  if (d) {
    const ra = d.road_address || {}, ja = d.address || {};
    return {
      query: q, how: "주소", x: +d.x, y: +d.y,
      road: ra.address_name || "", jibun: ja.address_name || d.address_name || "",
      bdong: ja.region_3depth_name || "", hdong: ja.region_3depth_h_name || "",
      bcode: ja.b_code || "", hcode: ja.h_code || "", building: ra.building_name || "",
    };
  }
  const k = await kakao("search/keyword.json", { query: q, size: 1 }, key);
  const p = (k.documents || [])[0];
  if (p) {
    return {
      query: q, how: "장소명", x: +p.x, y: +p.y, name: p.place_name,
      road: p.road_address_name || "", jibun: p.address_name || "", category: p.category_name || "",
    };
  }
  return null;
}

async function resolveCenter(args, key) {
  if (typeof args.x === "number" && typeof args.y === "number") return { x: args.x, y: args.y, label: `좌표(${args.x}, ${args.y})` };
  if (!args.address) throw new ToolError("기준 위치가 없습니다. address(주소·장소명) 또는 x·y 좌표를 넣으세요.");
  const g = await geocodeOne(args.address, key);
  if (!g) throw new ToolError(`기준 위치를 찾지 못했습니다: ${args.address}`);
  return { x: g.x, y: g.y, label: `${args.address} → ${g.road || g.jibun}${g.name ? ` (${g.name})` : ""}` };
}

async function collect(path, params, want, key) {
  const out = [];
  let meta = null;
  for (let page = 1; page <= 3 && out.length < want; page++) {
    const r = await kakao(path, { ...params, page, size: 15 }, key);
    meta = meta || r.meta;
    out.push(...(r.documents || []));
    if (!r.meta || r.meta.is_end) break;
  }
  return { docs: out.slice(0, want), total: meta ? meta.total_count : out.length, pageable: meta ? meta.pageable_count : out.length };
}

function schoolLevel(name) {
  if (/초등학교|초교/.test(name)) return "초등";
  if (/중학교/.test(name)) return "중";
  if (/고등학교|고교|과학고|외국어고|예술고/.test(name)) return "고";
  if (/대학교|대학|대학원/.test(name)) return "대학";
  return "기타";
}
const shortCat = s => String(s || "").split(" > ").slice(-2).join(">");

// ---------- 도구 ----------
async function run(name, args, key) {
  if (name === "kakao_geocode") {
    const rows = [];
    for (const q of args.queries) {
      const g = await geocodeOne(q, key);
      rows.push(g
        ? [q, g.how, g.name || g.building || "", g.road || "-", g.jibun || "-", g.bdong || "", g.hdong || "", g.bcode || "", round(g.x, 7), round(g.y, 7)].join("\t")
        : [q, "찾지 못함", "", "", "", "", "", "", "", ""].join("\t"));
    }
    return ["## 주소·좌표 변환", "", "입력\t방식\t명칭\t도로명주소\t지번주소\t법정동\t행정동\t법정동코드\t경도(x)\t위도(y)", ...rows,
      "", "법정동코드 앞 5자리는 시군구코드(실거래가 lawd_cd)로 쓸 수 있음. 출처: 카카오 로컬 API"].join("\n");
  }

  if (name === "kakao_coord_info") {
    const [a, r] = await Promise.all([
      kakao("geo/coord2address.json", { x: args.x, y: args.y }, key),
      kakao("geo/coord2regioncode.json", { x: args.x, y: args.y }, key),
    ]);
    const d = (a.documents || [])[0] || {};
    const regs = (r.documents || []).map(x => `${x.region_type === "B" ? "법정동" : "행정동"}: ${x.address_name} (${x.code})`);
    return [`## 좌표 (${args.x}, ${args.y})`, "",
      `도로명: ${(d.road_address && d.road_address.address_name) || "-"}`,
      `지번: ${(d.address && d.address.address_name) || "-"}`, ...regs, "", "출처: 카카오 로컬 API"].join("\n");
  }

  if (name === "kakao_nearby_facilities") {
    const c = await resolveCenter(args, key);
    const radius = Math.round(args.radius || 1000);
    const codes = [...new Set((args.categories && args.categories.length ? args.categories : DEFAULT_SET).map(catCode))];
    const listN = args.list_per_category === undefined ? 5 : args.list_per_category;
    const summary = [], detail = [];
    for (const code of codes) {
      const ex = EXCLUDE[code];
      const want = code === "SC4" || ex ? 45 : Math.max(listN, 1);
      let { docs, total, pageable } = await collect("search/category.json",
        { category_group_code: code, x: c.x, y: c.y, radius, sort: "distance" }, want, key);
      let exNote = "";
      if (ex) {
        const before = docs.length;
        docs = docs.filter(d => !ex.re.test(`${d.place_name} ${d.category_name}`));
        const dropped = before - docs.length;
        if (total <= pageable) total = docs.length;
        else total = `${docs.length}+`;
        if (dropped) exNote = `${ex.label} ${dropped}곳 제외${typeof total === "string" ? ` (상위 ${pageable}곳 기준)` : ""}`;
      }
      const nearest = docs[0];
      let extra = exNote;
      if (code === "SC4") {
        const cnt = {};
        docs.forEach(d => { const l = schoolLevel(d.place_name); cnt[l] = (cnt[l] || 0) + 1; });
        extra = ["초등", "중", "고", "대학", "기타"].filter(k => cnt[k]).map(k => `${k} ${cnt[k]}`).join(", ");
        if (total > pageable) extra += ` (상위 ${pageable}곳 기준)`;
      }
      summary.push([CATEGORIES[code], code, total, nearest ? nearest.place_name : "-", nearest ? fmtDist(+nearest.distance) : "-", nearest ? walk(+nearest.distance) : "-", extra].join("\t"));
      if (listN > 0 && docs.length) {
        detail.push(`### ${CATEGORIES[code]} (${total}곳 중 가까운 ${Math.min(listN, docs.length)}곳)`);
        detail.push("명칭\t직선거리\t도보(80m/분)\t주소\t세부분류\t경도\t위도");
        docs.slice(0, listN).forEach(d => detail.push([d.place_name, fmtDist(+d.distance), walk(+d.distance), d.road_address_name || d.address_name, shortCat(d.category_name), d.x, d.y].join("\t")));
        detail.push("");
      }
    }
    return [`## 반경 ${fmtDist(radius)} 생활편의시설`, `기준: ${c.label} (경도 ${round(c.x, 6)}, 위도 ${round(c.y, 6)})`, "",
      "구분\t코드\t시설 수\t최근접 시설\t직선거리\t도보\t비고", ...summary, "", ...detail,
      "주: 거리는 직선거리, 도보 시간은 직선거리÷80m/분 가정(실제 보행거리보다 짧게 나옴). 카카오에 등록된 장소 기준이라 폐업·중복 등록이 섞일 수 있음.",
      "출처: 카카오 로컬 API(카테고리 검색)"].join("\n");
  }

  if (name === "kakao_place_search") {
    const hasCenter = (typeof args.x === "number" && typeof args.y === "number") || !!args.address;
    const c = hasCenter ? await resolveCenter(args, key) : null;
    const params = { query: args.keyword };
    if (c) Object.assign(params, { x: c.x, y: c.y, radius: Math.round(args.radius || 3000), sort: "distance" });
    if (args.category) params.category_group_code = catCode(args.category);
    const { docs, total } = await collect("search/keyword.json", params, args.max_results || 15, key);
    const head = c ? "명칭\t직선거리\t방위\t주소\t분류\t경도\t위도" : "명칭\t주소\t분류\t경도\t위도";
    const rows = docs.map(d => c
      ? [d.place_name, fmtDist(+d.distance), bearing(c.x, c.y, +d.x, +d.y), d.road_address_name || d.address_name, shortCat(d.category_name), d.x, d.y].join("\t")
      : [d.place_name, d.road_address_name || d.address_name, shortCat(d.category_name), d.x, d.y].join("\t"));
    return [`## '${args.keyword}' 검색 (${total}건 중 ${docs.length}건)`,
      c ? `기준: ${c.label}, 반경 ${fmtDist(params.radius)}` : "", "", head, ...rows, "", "출처: 카카오 로컬 API(키워드 검색)"].join("\n");
  }

  if (name === "kakao_distance_table") {
    const c = await resolveCenter(args, key);
    const rows = [];
    for (const q of args.destinations) {
      const g = await geocodeOne(q, key);
      if (!g) { rows.push([q, "찾지 못함", "", "", "", "", ""].join("\t")); continue; }
      const m = haversine(c.x, c.y, g.x, g.y);
      rows.push([q, g.name || g.road || g.jibun, fmtDist(m), bearing(c.x, c.y, g.x, g.y), walk(m), round(g.x, 7), round(g.y, 7)].join("\t"));
    }
    return [`## 직선거리표`, `기준: ${c.label}`, "", "목적지\t찾은 위치\t직선거리\t방위\t도보(80m/분)\t경도\t위도", ...rows,
      "", "주: 직선거리 기준. 대중교통·차량 소요시간은 별도 확인 필요. 출처: 카카오 로컬 API 좌표로 계산"].join("\n");
  }

  throw new ToolError(`알 수 없는 도구: ${name}`);
}

module.exports = createHandler({
  serverInfo: { name: "kakao-local-mcp", version: "1.0.0" },
  instructions:
    "카카오 로컬 API 조회 서버. 주소·장소명→좌표·법정동코드는 kakao_geocode, 반경 내 교통·교육·생활시설 개수와 최근접 거리는 kakao_nearby_facilities, " +
    "비교사례 단지 등 키워드 장소 찾기는 kakao_place_search, 사업지→주요 거점 직선거리표는 kakao_distance_table, 좌표→주소는 kakao_coord_info. " +
    "거리는 모두 직선거리이며, 인용 시 조회일과 출처(카카오 로컬 API)를 표기한다.",
  tools: TOOLS,
  keyParam: "kakao_key",
  keyHeader: "X-Kakao-Key",
  envVar: "KAKAO_REST_KEY",
  run,
});
module.exports._internal = { run, haversine, bearing, catCode };
