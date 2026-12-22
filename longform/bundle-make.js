// bundle-make.js — 같은 주제 블로그 글 3~4편 → 6분 이상 묶음 영상 장면표(scenes.json) (쇼츠창 2026-12-22, 비광도기님 승인)
//
// 왜: 매일 2분 가로 영상은 조회 0~5회(12/22 채널 분석 R-42) — 비광도기님 결정(12/22): 2분 영상은 멈추고,
//     같은 주제 글 3~4편을 묶은 6분 이상 영상을 주 1~2편. 첫 편은 대본을 먼저 보고 진행.
// 실행 (run_daily.js 묶음 모드가 부름)
//   node bundle-make.js --id bundle_20261222_1 --jobs jobs/bundle_20261222_1/post_1.json,jobs/bundle_20261222_1/post_2.json,…
//   --dry : 클로드에 보낼 질문만 파일로 저장하고 끝
//   작업 파일 하나 = { postId, blogTitle, body } (GAS longform_jobs with_body에서 받은 것)
// 결과: jobs/<id>/scenes.json (scene-make.js와 같은 모양 + parts·chapters·posts) · jobs/<id>/img/scene_NN.png · logs/bundle_<시각>.txt
// 클로드 부르기·창고·도표 검사는 scene-make.js 것을 그대로 씀(구독 claude -p, 도구 0개 잠금)

'use strict';

const fs = require('fs');
const path = require('path');
const S = require('./scene-make.js');
const { passedDeadlines } = require('./bundle-pick.js');

const HERE = __dirname;
const argv = process.argv.slice(2);
const pickArg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const ID = pickArg('--id', '');
const JOB_FILES = String(pickArg('--jobs', '')).split(',').map((x) => x.trim()).filter(Boolean);
const DRY = argv.includes('--dry');
// 오늘(묶음 이름의 날짜) — 이미 지난 기한을 대사에 쓰지 않게 (12/22 34번 장면 "12월 10일 납부기한" 같은 일)
const TODAY = /^\d{8}$/.test(String(process.env.BUNDLE_TODAY || '')) ? process.env.BUNDLE_TODAY : ((ID.match(/^bundle_(\d{8})_/) || [])[1] || new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, ''));
const TODAY_KO = `${TODAY.slice(0, 4)}년 ${Number(TODAY.slice(4, 6))}월 ${Number(TODAY.slice(6, 8))}일`;
const MAX_TRIES = 4;
const USED_FILE = path.join(HERE, '창고_사용기록.json');
const SHORTAGE_FILE = path.join(HERE, '창고_부족기록.json');

// 길이 기준 — 대사 6.5자 ≈ 1초(scene-make.js와 같은 셈) + 구절 사이 쉼 → 2,300~2,900자면 약 6~8분
const SCENES_MIN = 32;
const SCENES_MAX = 42;
const CHARS_MIN = 2200;   // 12/22 첫 시험: 2,256자도 쉼 포함 약 6분 — 2,300은 아깝게 떨어뜨림
const CHARS_MAX = 2900;
const PART_SCENES_MIN = 5;
const BANNED_WORDS = /무조건|100%\s*(?:받|지급|보장|가능)|전원\s*지급|누구나\s*받|반드시\s*받|저도|제가 직접|해 봤는데|추천드립니다|가입하세요|매수|투자하세요|수익 보장/;

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
const RUN = stamp();
const LOG_DIR = path.join(HERE, 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const RUN_LOG = path.join(LOG_DIR, `bundle_${RUN}.txt`);
function log(...a) {
  const line = a.join(' ');
  console.log(line);
  try { fs.appendFileSync(RUN_LOG, `${line}\r\n`, 'utf8'); } catch (e) { /* 무시 */ }
}
function readJson(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return def; }
}

// 구절이 36자를 넘으면 가운데 가까운 띄어쓰기에 쉼표를 넣어 나눔 (12/22 첫 시험: 3번 모두 이것 때문에 떨어짐 — 내용은 그대로, 읽을 때 쉼만 생김)
function splitLongPhrases(nar) {
  const fixPhrase = (ph) => {
    if (ph.length <= 36) return ph;
    const mid = Math.floor(ph.length / 2);
    const sp = [...ph.matchAll(/ /g)].map((m) => m.index).filter((i) => i > 4 && i < ph.length - 4);
    if (!sp.length) return ph;
    const k = sp.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
    const left = ph.slice(0, k).replace(/[,，]$/, '');
    return `${fixPhrase(`${left},`)} ${fixPhrase(ph.slice(k + 1))}`;
  };
  return String(nar).split(/(?<=[.?!])\s+/).map((sent) => sent.split(/(?<=,)\s+/).map(fixPhrase).join(' ')).join(' ');
}

function buildPrompt(posts, retryNote, guide, topics, prevAnswer) {
  const n = posts.length;
  const list = posts.map((p, i) => `${i + 1}. ${p.blogTitle}`).join('\n');
  const bodies = posts.map((p, i) => `===== [글 ${i + 1}] ${p.blogTitle} =====\n${p.body}`).join('\n\n');
  return `너는 5060 세대를 위한 생활 금융·제도 설명 유튜브 영상의 장면표를 쓰는 작가야.
아래 [블로그 글 ${n}편]만 근거로, 같은 주제의 글 ${n}편을 하나로 묶은 가로 영상 1편(6~8분)의 장면표를 JSON 하나로만 답해줘. JSON 밖에는 아무 글자도 쓰지 마.

[영상 구성 — part 칸으로 표시]
- 장면 ${SCENES_MIN}~${SCENES_MAX}개. 대사(narration) 합계 ${CHARS_MIN}~${CHARS_MAX}자(공백 포함). 장면당 대사 50~110자, 1~2문장.
- part 0 (오프닝, 2~3장면): 1장면은 인사 없이 시작함. 첫 문장은 30자 이하로, 시청자가 놓치면 손해 보는 점이나 결론 숫자를 바로 말함(예: "퇴직 후 건보료가 2배로 뛰었다면, 3년은 줄일 수 있습니다"처럼 — 단, 숫자는 본문 숫자만). chart는 "큰제목"(영상 제목을 2줄로). 2장면은 이 영상에서 다룰 ${n}가지를 알려 줌(chart "체크목록" 또는 "단계흐름", 항목은 각 글의 주제를 짧게).
- part 1~${n}: 글 1~${n}을 순서대로 한 part씩. part마다 ${PART_SCENES_MIN}~9장면. part 첫 장면 chart는 "큰제목"(그 장의 제목), 대사는 "첫 번째로, …"처럼 몇 번째 이야기인지 알림. 그 글의 소제목(##) 순서를 따라가고, 구간 내용에 가장 맞는 도표 틀을 고름.
- part ${n + 1} (비교·정리, 3~5장면): 글들을 이어서 보는 사람에게 무엇이 더 유리한지·무엇부터 확인할지 비교함(chart "나란히비교" 또는 "조건분기" 등). 숫자는 본문 숫자만. 마지막 장면 chart는 "체크목록", 대사는 본문에 나온 공식 기관 이름으로 확인하라는 당부와 "궁금한 점은 댓글로 남겨 주세요" 같은 댓글 한 문장으로 끝냄.
- 같은 내용을 part마다 되풀이하지 말 것. 영상 전체가 한 사람에게 순서대로 설명하는 흐름이어야 함.

[말과 숫자 규칙]
- 대사는 존댓말, 귀로 듣기 쉬운 짧은 문장. 긴 문장은 쉼표(,)로 끊고, 쉼표·마침표 사이 한 구절은 36자 이하.
- 숫자는 아라비아 숫자로(예: 30%, 3만 원, 1년). 네 글의 본문·제목에 없는 숫자·날짜·기관명·전화번호는 대사와 도표 어디에도 넣지 마. 본문 숫자를 더하거나 빼서 새 숫자를 만들어야 하면 계산식 틀에만 쓰고, 그 계산이 정확해야 함.
- 오늘은 ${TODAY_KO}. 본문에 나온 기한·신청 기간 가운데 이미 지난 날짜("○월 ○일까지" 등)는 대사·도표에 쓰지 말고, 아직 남은 기한만 씀.
- 곱하기·빼기가 두 번 이어지는 계산은 중간 결과를 보여 주도록 계산식 틀에 rows 두 줄로 씀: {"type":"계산식","title":"…","rows":[{"terms":[{"label":"…","value":"A"},{"label":"…","value":"B"}],"ops":["×"],"result":{"label":"…","value":"중간 결과"}},{"terms":[{"label":"…","value":"중간 결과"},{"label":"…","value":"C"}],"ops":["×"],"result":{"label":"…","value":"최종 결과"}}]} — 줄마다 계산이 정확해야 함.
- 연도·날짜는 본문 표기 그대로(예: 2026년, 2027년 4월 21일). "24~26년"처럼 줄이거나 "2027.4.21"처럼 점으로 쓰지 마.
- 과장·보장 표현 금지: "무조건", "100% 받는다", "전원 지급", "누구나 받는다" 같은 말을 쓰지 말고, 누가·언제까지·어떤 조건일 때인지 본문대로 말함.
- 본문에 없는 내용, 지어낸 경험담("저도 해 봤는데"), 투자·상품 가입 권유, 단정적 수익 약속은 금지. 마크다운 기호(**, ==, ##)는 쓰지 마.

[제목 — title 칸]
- 40자 이하. 제도 이름만 늘어놓지 말고 "당사자 상황 + 숫자"로(예: "퇴직 후 건보료 2배? 3년간 줄이는 신청법"처럼 — 숫자는 본문 숫자만).
- chapters 칸: part 1~${n + 1}마다 유튜브 목차에 쓸 짧은 제목(20자 이하).
- source 칸: 영상 바닥에 작게 고정할 출처 한 줄(70자 이하, "자료 기준: "으로 시작). 본문에 나온 공식 기관 이름과 발표 시기·기준 연도만 씀(예: "자료 기준: 국민건강보험공단 발표(2026년 11월) / 2026년 보험료율 7.19%"처럼 — 숫자는 본문 숫자만).

[그림 규칙 — img·want·match 칸]
- 그림은 아래 [그림 창고]에서 고름. 장면 대사에 가장 맞는 번호 하나를 img에 씀(예: "E06").
- want: 이 장면에 원래 가장 어울리는 그림을 한 줄로(30자 이하). 창고에 없어도 솔직하게 씀.
- match: "딱맞음" / "비슷함" / "대체" 중 하나 — 부풀리지 말고 정직하게.
- 한 영상 안에서 같은 번호를 두 번 쓰지 마. "[금지:최근 사용]" 번호는 쓰지 마. "[되도록 피함]" 번호는 다른 마땅한 그림이 없을 때만.
${topics && topics.length ? `- 주제 그림 후보: ${topics.map((x) => `${x.id} ${x.name}`).join(', ')} — 1장면을 포함해 2~4장은 이 후보 중에서 고름.\n` : ''}- "부부" 그림을 5~10장 섞음(4~12장까지 허용). "칠판" 그림은 4장까지이고, 칠판 그림을 쓴 장면에만 "board":"내림막대" 또는 "오름막대"를 넣음.

${S.TEMPLATE_GUIDE}

${guide}

[답 모양]
{"title":"영상 제목","chapters":[{"part":1,"title":"…"}, …],"source":"자료 기준: …","scenes":[{"no":1,"part":0,"img":"A02","want":"…","match":"딱맞음","chart":{…},"narration":"…"}, …]}
${retryNote ? `\n[지난 답에서 고칠 것 — 아래 지난 답을 바탕으로 이 항목만 고치고, 나머지 장면은 그대로 두어 전체 JSON을 다시 답해줘]\n${retryNote}\n${prevAnswer ? `\n[지난 답]\n${prevAnswer}\n` : ''}` : ''}
[묶을 글 ${n}편]
${list}

[블로그 글 ${n}편]
${bodies}
`;
}

function validate(data, posts, cat, bans, topics) {
  const errs = [];
  const n = posts.length;
  const allText = posts.map((p) => `${p.blogTitle}\n${p.body}`).join('\n');
  const plain = allText.replace(/\*\*|==|~~/g, '').replace(/^#+\s*/gm, '');
  const bodyNums = new Set(S.numTokens(plain));
  const bodyAmts = S.moneySet(plain);
  if (!data || !Array.isArray(data.scenes)) return ['scenes 목록이 없음'];
  const sc = data.scenes;
  if (sc.length < SCENES_MIN || sc.length > SCENES_MAX) errs.push(`장면이 ${sc.length}개 — ${SCENES_MIN}~${SCENES_MAX}개여야 함`);
  if (!data.title || String(data.title).length > 40) errs.push('title은 1~40자여야 함');
  if (BANNED_WORDS.test(String(data.title || ''))) errs.push('title에 과장·보장 표현이 있음');
  if (!Array.isArray(data.chapters) || data.chapters.length !== n + 1) errs.push(`chapters는 part 1~${n + 1}마다 하나씩 ${n + 1}개여야 함`);
  else data.chapters.forEach((c, i) => { if (!c || !c.title || String(c.title).length > 20) errs.push(`chapters[${i}].title은 1~20자여야 함`); });
  const src = String(data.source || '').trim();
  if (!/^자료 기준: /.test(src) || src.length > 70) errs.push('source는 "자료 기준: "으로 시작하는 70자 이하 한 줄이어야 함');
  else S.numTokens(src).forEach((x) => { if (!bodyNums.has(x)) errs.push(`source 숫자 "${x}"가 네 글 어디에도 없음`); });
  let total = 0;
  let couples = 0;
  let boards = 0;
  const seen = new Set();
  const partCount = {};
  let lastPart = -1;
  sc.forEach((s, i) => {
    const no = i + 1;
    const part = Number(s.part);
    if (!Number.isInteger(part) || part < 0 || part > n + 1) errs.push(`${no}장면 part ${s.part} — 0~${n + 1} 중 하나`);
    else {
      if (part < lastPart) errs.push(`${no}장면 part ${part}가 앞 장면 part ${lastPart}보다 작음 — part는 0부터 차례로`);
      if (part !== lastPart && part >= 1 && part <= n && (s.chart || {}).type !== '큰제목') errs.push(`${no}장면은 part ${part}의 첫 장면 — chart는 큰제목이어야 함`);
      lastPart = Math.max(lastPart, part);
      partCount[part] = (partCount[part] || 0) + 1;
    }
    const nar = String(s.narration || '');
    total += nar.length;
    if (nar.length < 40 || nar.length > 120) errs.push(`${no}장면 대사 ${nar.length}자 — 50~110자로`);
    if (/\*\*|==|##/.test(nar)) errs.push(`${no}장면 대사에 마크다운 기호가 있음`);
    if (BANNED_WORDS.test(nar)) errs.push(`${no}장면 대사에 금지 표현(과장·보장·경험담·권유)이 있음`);
    nar.split(/(?<=[.?!])\s+/).forEach((sent) => sent.split(/(?<=,)\s+/).forEach((ph) => {
      if (ph.length > 36) errs.push(`${no}장면 구절 "${ph}" ${ph.length}자 — 쉼표로 끊어 36자 이하로`);
    }));
    const it = cat.byId[String(s.img || '').trim()];
    if (!it) errs.push(`${no}장면 img "${s.img}"는 창고에 없는 번호`);
    else {
      if (seen.has(it.id)) errs.push(`${no}장면 img ${it.id}를 이미 다른 장면에 씀 — 한 영상 안에서 한 번만`);
      seen.add(it.id);
      if (bans.hard.has(it.id)) errs.push(`${no}장면 img ${it.id}는 최근 글에 쓴 그림(금지)`);
      if (it.couple) couples += 1;
      if (it.board && !s.board) errs.push(`${no}장면 칠판 그림 ${it.id}에는 board("내림막대"/"오름막대")를 넣어야 함`);
      if (!it.board && s.board) errs.push(`${no}장면 board는 칠판 그림에만 — ${it.id}는 칠판 그림이 아님`);
    }
    if (!s.want || String(s.want).length > 40) errs.push(`${no}장면 want는 1~40자여야 함`);
    if (!S.MATCHES.includes(s.match)) errs.push(`${no}장면 match는 "딱맞음"·"비슷함"·"대체" 중 하나`);
    if (s.board) {
      boards += 1;
      if (!['내림막대', '오름막대'].includes(s.board)) errs.push(`${no}장면 board는 "내림막대" 또는 "오름막대"만`);
    }
    const c = s.chart || {};
    const rowsFormula = c.type === '계산식' && Array.isArray(c.rows);
    if (!S.LIMITS[c.type]) errs.push(`${no}장면 chart.type "${c.type}"은 13가지 틀에 없음`);
    else if (rowsFormula) {
      if (c.rows.length < 1 || c.rows.length > 2) errs.push(`${no}장면 계산식 rows는 1~2줄`);
      c.rows.forEach((r, k) => {
        if (!r || !Array.isArray(r.terms) || r.terms.length !== 2 || !Array.isArray(r.ops) || !r.result || !r.result.label || !r.result.value) errs.push(`${no}장면 계산식 rows[${k}]는 terms 2개·ops·result(label·value)가 있어야 함`);
      });
      if (c.title && String(c.title).length > 22) errs.push(`${no}장면 chart.title이 22자를 넘음`);
    } else {
      const e = S.LIMITS[c.type](c);
      if (e) errs.push(`${no}장면 ${c.type}: ${e.trim()}`);
      if (c.title && String(c.title).length > 22) errs.push(`${no}장면 chart.title이 22자를 넘음`);
    }
    const allowed = new Set();
    if (rowsFormula) {
      c.rows.forEach((r, k) => {
        if (!r || !Array.isArray(r.terms) || !r.result) return;
        const fe = S.checkFormula({ terms: r.terms, ops: r.ops || [], result: r.result });
        if (fe) errs.push(`${no}장면 rows[${k}] ${fe}`);
        else S.numTokens(r.result.value).forEach((x) => allowed.add(x));
      });
    }
    // 이미 지난 기한 (오늘 날짜 기준)
    const pd = passedDeadlines([nar, ...S.chartStrings(c)].join(' '), `${TODAY}_r0`, TODAY);
    if (pd.length) errs.push(`${no}장면에 이미 지난 기한 "${pd.join(', ')}" — 빼거나 아직 남은 기한만 쓸 것(오늘 ${TODAY_KO})`);
    if (c.type === '계산식' && Array.isArray(c.terms) && c.result) {
      const fe = S.checkFormula(c);
      if (fe) errs.push(`${no}장면 ${fe}`);
      else S.numTokens(c.result.value).forEach((x) => allowed.add(x));
    }
    [nar, ...S.chartStrings(c)].forEach((str) => {
      const ok = new Set();
      S.moneyExprs(str).forEach((e) => { if (bodyAmts.has(Math.round(S.amount(e)))) S.numTokens(e).forEach((x) => ok.add(x)); });
      S.numTokens(str).forEach((x) => {
        if (!bodyNums.has(x) && !allowed.has(x) && !ok.has(x)) errs.push(`${no}장면 숫자 "${x}"가 네 글 어디에도 없음 (${String(str).slice(0, 30)})`);
      });
    });
  });
  if (total < CHARS_MIN || total > CHARS_MAX) errs.push(`대사 합계 ${total}자 — ${CHARS_MIN}~${CHARS_MAX}자로`);
  if (couples < 4 || couples > 12) errs.push(`부부 그림 ${couples}장 — 4~12장으로`);
  if (boards > 4) errs.push(`칠판 그림 ${boards}장 — 4장까지`);
  if (!(partCount[0] >= 2 && partCount[0] <= 3)) errs.push(`part 0(오프닝) ${partCount[0] || 0}장면 — 2~3장면으로`);
  for (let p = 1; p <= n; p += 1) if (!(partCount[p] >= PART_SCENES_MIN && partCount[p] <= 9)) errs.push(`part ${p}(글 ${p}) ${partCount[p] || 0}장면 — ${PART_SCENES_MIN}~9장면으로`);
  if (!(partCount[n + 1] >= 3 && partCount[n + 1] <= 5)) errs.push(`part ${n + 1}(비교·정리) ${partCount[n + 1] || 0}장면 — 3~5장면으로`);
  if (topics && topics.length && !sc.some((s) => topics.some((x) => x.id === String(s.img || '').trim()))) errs.push(`주제 그림 후보(${topics.map((x) => x.id).join(', ')}) 중 하나도 안 씀`);
  if (sc[0] && (sc[0].chart || {}).type !== '큰제목') errs.push('1장면 chart는 큰제목이어야 함');
  if (sc[0] && /^(안녕|반갑|오늘은|여러분 안녕)/.test(String(sc[0].narration || '').trim())) errs.push('1장면은 인사 없이 손해·결론 숫자로 시작해야 함');
  const last = sc[sc.length - 1];
  if (last && (last.chart || {}).type !== '체크목록') errs.push('마지막 장면 chart는 체크목록이어야 함');
  return [...new Set(errs)];
}

(async () => {
  if (!/^bundle_\d{8}_\d+$/.test(ID) || JOB_FILES.length < 2 || JOB_FILES.length > 4) {
    log('사용법: node bundle-make.js --id bundle_20261222_1 --jobs 글1.json,글2.json[,글3.json,글4.json] [--dry]');
    process.exit(2);
  }
  const posts = JOB_FILES.map((f) => readJson(path.resolve(f), null));
  const bad = posts.findIndex((p) => !p || typeof p.body !== 'string' || p.body.length < 300);
  if (bad >= 0) { log(`[중단] 작업 파일 ${JOB_FILES[bad]}의 본문이 없거나 너무 짧음`); process.exit(2); }
  log(`=== bundle-make · ${ID} · ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })} KST · 글 ${posts.length}편 ===`);
  posts.forEach((p, i) => log(`  글 ${i + 1}: ${p.postId} · ${p.blogTitle} · 본문 ${p.body.length}자`));
  const outDir = path.join(HERE, 'jobs', ID);
  fs.mkdirSync(outDir, { recursive: true });
  const cat = S.loadCatalog();
  if (!cat || cat.usable.length === 0) { log('[중단] 창고 목록을 못 읽음'); process.exit(2); }
  const used = S.loadUsed();
  const bans = S.recentBans(used, ID);
  const guide = S.catalogGuide(cat, bans);
  const topics = S.topicCandidates(cat, posts.map((p) => p.blogTitle).join(' '), bans);
  log(`창고 그림 ${cat.usable.length}장 · 최근 금지 ${bans.hard.size}장 · 주제 그림 후보 ${topics.length ? topics.map((x) => x.id).join(',') : '없음'}`);
  if (DRY) {
    fs.writeFileSync(path.join(outDir, '_prompt.txt'), buildPrompt(posts, '', guide, topics), 'utf8');
    log(`(--dry) 질문만 저장: ${path.join(outDir, '_prompt.txt')}`);
    return;
  }
  let note = '';
  let prevAnswer = '';
  let data = null;
  let errs = [];
  let tries = 0;
  for (tries = 1; tries <= MAX_TRIES; tries += 1) {
    log(`[${tries}/${MAX_TRIES}] 클로드에게 묶음 장면표 요청…`);
    // eslint-disable-next-line no-await-in-loop
    const r = await S.runClaude(buildPrompt(posts, note, guide, topics, prevAnswer));
    if (!r.ok) { log(`  ✘ ${r.problem}`); if (/\[잠금\]/.test(r.problem)) break; continue; }
    log(`  받음 ${r.sec}초 · ${r.text.length}자`);
    fs.writeFileSync(path.join(outDir, `_answer_${tries}.txt`), r.text, 'utf8');
    data = S.parseJson(r.text);
    if (!data) { errs = ['답이 JSON 모양이 아님']; note = 'JSON 하나로만 답해야 함 (앞뒤 설명 없이)'; prevAnswer = ''; log('  ✘ JSON을 못 읽음'); continue; }
    errs = validate(data, posts, cat, bans, topics);
    // 남은 문제가 "구절 36자 넘음"뿐이면 그 장면만 쉼표로 나눠 통과시킴(내용은 그대로) — 그 밖의 문제가 있으면 클로드에게 고치게 함
    if (errs.length && errs.every((e) => /구절 ".*" \d+자 — 쉼표로 끊어/.test(e)) && Array.isArray(data.scenes)) {
      let fixed = 0;
      data.scenes.forEach((sc) => { const t = splitLongPhrases(sc.narration || ''); if (t !== String(sc.narration || '')) { sc.narration = t; fixed += 1; } });
      errs = validate(data, posts, cat, bans, topics);
      log(`  (긴 구절만 남아 쉼표로 나눔 ${fixed}장면 → 검사 ${errs.length}건)`);
    }
    prevAnswer = JSON.stringify(data);
    if (errs.length === 0) { log('  ✓ 검사 통과'); break; }
    log(`  ✘ 검사 ${errs.length}건`);
    errs.slice(0, 40).forEach((e) => log(`    - ${e}`));
    note = errs.slice(0, 40).map((e) => `- ${e}`).join('\n');
  }
  if (!data || errs.length) {
    log(`=== 결과: 실패 — ${MAX_TRIES}번 시도 뒤에도 검사 ${errs.length}건 남음 ===`);
    process.exit(1);
  }
  const scenes = data.scenes.map((s, i) => {
    const it = cat.byId[String(s.img).trim()];
    return {
      no: i + 1,
      part: Number(s.part),
      sec: Math.round((String(s.narration).length / 6.5) * 10) / 10,
      img: it.id,
      img_name: it.name,
      img_file: it.file,
      want: s.want,
      match: s.match,
      couple: it.couple === true,
      ref: it.couple ? S.REF_COUPLE : S.REF_SOLO,
      scene: it.scene,
      camera: it.camera,
      ...(s.board ? { board: s.board } : {}),
      chart: s.chart,
      narration: s.narration,
    };
  });
  const prev = path.join(outDir, 'scenes.json');
  if (fs.existsSync(prev)) fs.copyFileSync(prev, path.join(outDir, `scenes_이전_${RUN}.json`));
  const imgDir = path.join(outDir, 'img');
  fs.mkdirSync(imgDir, { recursive: true });
  fs.readdirSync(imgDir).filter((f) => /^scene_\d+\.png$/.test(f)).forEach((f) => fs.unlinkSync(path.join(imgDir, f)));
  scenes.forEach((s) => fs.copyFileSync(path.join(HERE, s.img_file), path.join(imgDir, `scene_${String(s.no).padStart(2, '0')}.png`)));
  const out = {
    post: ID,
    bundle: true,
    title: data.title,
    chapters: data.chapters,
    source: String(data.source || '').trim(),
    posts: posts.map((p) => ({ postId: p.postId, blogTitle: p.blogTitle, blogLink: p.blogLink || '' })),
    made: RUN,
    model: 'sonnet',
    tries,
    note: 'bundle-make.js 묶음 영상 장면표 (12/22)',
    img_dir: 'img',
    scenes,
  };
  fs.writeFileSync(prev, JSON.stringify(out, null, 2), 'utf8');
  const total = scenes.reduce((a, s) => a + s.narration.length, 0);
  log(`저장: ${prev} · 장면 ${scenes.length}개 · 대사 ${total}자(약 ${Math.round(total / 6.5 / 6) / 10}분) · 대체 ${scenes.filter((s) => s.match === '대체').length}장`);
  // 읽기 쉬운 대본 파일 — 비광도기님 확인용
  const lines = [`# ${data.title}`, '', `묶은 글: ${posts.map((p) => p.postId).join(', ')}`, `장면 ${scenes.length}개 · 대사 ${total}자(약 ${Math.round(total / 6.5 / 6) / 10}분, 쉼 포함 실제 길이는 렌더 뒤 확인)`, ''];
  let lastPart = -1;
  scenes.forEach((s) => {
    if (s.part !== lastPart) {
      const ch = s.part === 0 ? '오프닝' : ((data.chapters || []).find((c) => Number(c.part) === s.part) || {}).title || `part ${s.part}`;
      lines.push('', `## ${s.part}. ${ch}`);
      lastPart = s.part;
    }
    lines.push(`${s.no}. [${s.chart.type} · ${s.img} ${s.img_name} · ${s.match}] ${s.narration}`);
  });
  fs.writeFileSync(path.join(outDir, '대본.md'), lines.join('\n') + '\n', 'utf8');
  const usedNext = used.filter((u) => u.post !== ID);
  usedNext.push({ post: ID, made: RUN, madeIso: new Date().toISOString(), ids: scenes.map((s) => s.img) });
  fs.writeFileSync(USED_FILE, JSON.stringify(usedNext, null, 1), 'utf8');
  const shortage = readJson(SHORTAGE_FILE, []);
  const shortNext = (Array.isArray(shortage) ? shortage : []).filter((x) => x.post !== ID);
  const kst = new Date(Date.now() + 9 * 3600000).toISOString().replace('T', ' ').slice(0, 16);
  scenes.filter((s) => s.match === '대체').forEach((s) => shortNext.push({ kst, post: ID, title: data.title, no: s.no, want: s.want, used: `${s.img} ${s.img_name}` }));
  fs.writeFileSync(SHORTAGE_FILE, JSON.stringify(shortNext, null, 1), 'utf8');
  log('=== 결과: 성공 ===');
})();
