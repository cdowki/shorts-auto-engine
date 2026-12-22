// bundle-pick.js — 묶음 영상에 넣을 같은 주제 글 3~4편 고르기 (쇼츠창 2026-12-22, 비광도기님 승인)
//
// 대응 순서(12/22 비광도기님 결정):
//   1) 최근 4주 글에서 좁은 주제 3~4편 → 없으면 같은 4주에서 넓은 주제(큰 줄기)로
//   2) 그래도 없으면 8주로 넓힘 (기한이 이미 지난 내용에 기대는 글은 뺌)
//   3) 그래도 없으면 이번 회차는 건너뜀(결과 파일에 found:false)
//   2편짜리 묶음과 이미 묶음에 쓴 글의 재사용은 하지 않음
// 실행 (run_daily.js 묶음 모드 pick 단계가 부름)
//   node bundle-pick.js --jobs-file out/_pick_jobs.json --out out/_pick.json [--today 20261222]
//   jobs-file = [{ postId, blogTitle, blogLink, body }] (GAS longform_jobs with_body)
// 결과: --out 파일 { found, level, window, theme, posts, why, notes, candidates, used } · logs/pick_<시각>.txt
// 클로드 부르기는 scene-make.js 것(구독 claude -p, 도구 0개 잠금)을 그대로 씀

'use strict';

const fs = require('fs');
const path = require('path');
const S = require('./scene-make.js');

const HERE = __dirname;
const argv = process.argv.slice(2);
const pickArg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const JOBS_FILE = pickArg('--jobs-file', '');
const OUT_FILE = pickArg('--out', path.join(HERE, 'out', '_pick.json'));
const WINDOWS = [28, 56];          // 최근 4주 → 8주
const MIN_POSTS = 3;
const MAX_POSTS = 4;
const TRIES_PER_WINDOW = 2;
const SNIPPET = 260;               // 클로드에게 보여 줄 본문 앞부분 글자 수

function kstToday() {
  return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '');
}
const TODAY = /^\d{8}$/.test(String(pickArg('--today', ''))) ? pickArg('--today', '') : kstToday();

const LOG_DIR = path.join(HERE, 'logs');
if (require.main === module) fs.mkdirSync(LOG_DIR, { recursive: true });
const RUN_LOG = path.join(LOG_DIR, `pick_${new Date(Date.now() + 9 * 3600000).toISOString().replace(/[-:T]/g, '').slice(0, 14)}.txt`);
function log(...a) {
  const line = `[${new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 19)}] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(RUN_LOG, `${line}\n`, 'utf8');
}

function ymd(s) {
  const m = String(s).match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}
function daysBetween(a, b) {
  return Math.round((ymd(b) - ymd(a)) / 86400000);
}

// 이미 묶음 영상에 쓴 글 (jobs/bundle_*/scenes.json 의 posts)
function usedPosts() {
  const set = new Set();
  const dir = path.join(HERE, 'jobs');
  if (!fs.existsSync(dir)) return set;
  fs.readdirSync(dir).filter((d) => /^bundle_\d{8}_\d+$/.test(d)).forEach((d) => {
    try {
      const sc = JSON.parse(fs.readFileSync(path.join(dir, d, 'scenes.json'), 'utf8'));
      (sc.posts || []).forEach((p) => p && p.postId && set.add(String(p.postId)));
    } catch (e) { /* 장면표가 없는 묶음(대본 실패)은 건너뜀 */ }
  });
  return set;
}

// 본문에서 "기한" 날짜를 찾아 오늘보다 앞선 것만 돌려줌 (예: "12월 10일까지", "2026년 3월 31일 마감")
function passedDeadlines(body, postId, todayStr) {
  const out = [];
  const base = ymd(postId);
  const today = ymd(todayStr || TODAY);
  if (!base || !today) return out;
  const re = /(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일\s*(?:\([^)]{1,3}\)\s*)?(까지|마감|이전|전까지|이내)/g;
  let m;
  const seen = new Set();
  while ((m = re.exec(String(body))) !== null) {
    let y = m[1] ? +m[1] : base.getUTCFullYear();
    const mo = +m[2];
    const d = +m[3];
    if (mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    let dt = new Date(Date.UTC(y, mo - 1, d));
    // 연도 없이 쓴 날짜가 글 날짜보다 두 달 넘게 앞이면 다음 해로 봄 (12월 글의 "1월 31일까지")
    if (!m[1] && (base - dt) / 86400000 > 60) { y += 1; dt = new Date(Date.UTC(y, mo - 1, d)); }
    if (dt < today) {
      const key = `${m[1] ? `${m[1]}년 ` : ''}${mo}월 ${d}일${m[4]}`;
      if (!seen.has(key)) { seen.add(key); out.push(key); }
    }
  }
  return out.slice(0, 4);
}

function buildPrompt(cands, windowDays, note) {
  const lines = cands.map((c) => `- ${c.postId} | ${c.blogTitle}${c.passed.length ? ` | 이미 지난 기한: ${c.passed.join(', ')}` : ''}\n  앞부분: ${c.snippet}`);
  return `너는 5060 세대를 위한 생활 금융 유튜브 채널의 편집자다.
아래는 최근 ${windowDays}일 동안 쓴 블로그 글 목록이다(오늘 ${TODAY}). 이 가운데 같은 주제 글 ${MIN_POSTS}~${MAX_POSTS}편을 골라 6분 넘는 설명 영상 1편으로 묶으려 한다.

고르는 규칙
1. 먼저 "좁은 주제"를 찾아라: 한 제도·한 문제를 여러 면에서 다룬 글들 (예: 건강보험 피부양자·지역보험료·이의신청).
2. 좁은 주제로 ${MIN_POSTS}편이 안 되면 "넓은 주제"로 묶어라: 같은 시청자가 한 번에 궁금해할 큰 줄기 (예: 퇴직 직후 챙길 건보료·연금·퇴직금). 억지로 엮이는 글은 넣지 마라.
3. 글의 핵심 안내가 이미 지난 기한·신청 기간에 기대는 글은 빼라. 지난 날짜가 곁가지로만 나오면 넣어도 된다.
4. 내용이 거의 같은 글 2편은 함께 넣지 마라.
5. posts는 시청자가 이해하기 쉬운 순서로 적어라.
6. 알맞은 묶음이 없으면 found를 false로 하라. 2편만으로는 묶지 마라.
${note ? `\n지난 답의 문제 — 이것만 고쳐서 다시 답하라:\n${note}\n` : ''}
글 목록
${lines.join('\n')}

JSON 하나로만 답하라(앞뒤 설명 없이):
{"found": true, "level": "좁은 주제" 또는 "넓은 주제", "theme": "묶음 주제 한 줄", "posts": ["글번호", …], "why": "왜 한 영상으로 이어지는지 2문장", "skipped": [{"id": "글번호", "why": "뺀 까닭(기한 지남·중복 등)"}]}
묶음이 없으면: {"found": false, "why": "까닭 한 줄"}`;
}

function check(data, cands) {
  const ids = new Set(cands.map((c) => c.postId));
  const errs = [];
  if (!data || typeof data !== 'object') return ['답이 JSON이 아님'];
  if (data.found === false) return [];
  if (data.found !== true) errs.push('found는 true 또는 false');
  if (!['좁은 주제', '넓은 주제'].includes(data.level)) errs.push('level은 "좁은 주제" 또는 "넓은 주제"');
  const p = Array.isArray(data.posts) ? data.posts.map(String) : [];
  if (p.length < MIN_POSTS || p.length > MAX_POSTS) errs.push(`posts는 ${MIN_POSTS}~${MAX_POSTS}편 (지금 ${p.length}편)`);
  if (new Set(p).size !== p.length) errs.push('posts에 같은 글이 두 번 있음');
  p.filter((x) => !ids.has(x)).forEach((x) => errs.push(`목록에 없는 글 번호 ${x}`));
  if (!String(data.theme || '').trim()) errs.push('theme이 비어 있음');
  return errs;
}

async function main() {
  log(`=== bundle-pick · 오늘 ${TODAY} ===`);
  let jobs = [];
  try { jobs = JSON.parse(fs.readFileSync(path.resolve(JOBS_FILE), 'utf8')); } catch (e) { log(`[중단] 글 목록 파일을 못 읽음: ${e.message}`); process.exit(2); }
  const used = usedPosts();
  // 자동 운행이 "다른 글 조합으로 다시" 할 때 뺄 글 (bundle-auto.js가 PICK_EXCLUDE로 넘김)
  String(process.env.PICK_EXCLUDE || '').split(/[\s,]+/).filter((x) => /^\d{8}_r\d+$/.test(x)).forEach((x) => used.add(x));
  const all = (Array.isArray(jobs) ? jobs : [])
    .filter((j) => /^\d{8}_r\d+$/.test(String(j.postId)) && typeof j.body === 'string' && j.body.length >= 300)
    .map((j) => ({
      postId: String(j.postId),
      blogTitle: String(j.blogTitle || '').trim(),
      age: daysBetween(String(j.postId), TODAY),
      snippet: String(j.body).replace(/\s+/g, ' ').trim().slice(0, SNIPPET),
      passed: passedDeadlines(j.body, String(j.postId)),
    }))
    .filter((c) => c.age >= 0);
  log(`글 목록 ${Array.isArray(jobs) ? jobs.length : 0}편 · 본문 있는 글 ${all.length}편 · 이미 묶음에 쓴 글 ${used.size}편`);

  const result = { found: false, today: TODAY, used: [...used] };
  for (const w of WINDOWS) {
    const cands = all.filter((c) => c.age <= w && !used.has(c.postId)).sort((a, b) => a.postId.localeCompare(b.postId));
    log(`[${w}일] 후보 ${cands.length}편${cands.filter((c) => c.passed.length).length ? ` (기한 지난 날짜가 보이는 글 ${cands.filter((c) => c.passed.length).length}편)` : ''}`);
    if (cands.length < MIN_POSTS) { log(`  후보가 ${MIN_POSTS}편보다 적음 — 넘어감`); continue; }
    let note = '';
    for (let t = 1; t <= TRIES_PER_WINDOW; t += 1) {
      // eslint-disable-next-line no-await-in-loop
      const r = await S.runClaude(buildPrompt(cands, w, note));
      if (!r.ok) { log(`  ✘ 클로드 실패: ${r.problem}`); if (/\[잠금\]/.test(r.problem)) process.exit(1); continue; }
      log(`  받음 ${r.sec}초 · ${r.text.length}자`);
      const data = S.parseJson(r.text);
      const errs = check(data, cands);
      if (errs.length) { note = errs.map((e) => `- ${e}`).join('\n'); log(`  ✘ 검사 ${errs.length}건: ${errs.join(' / ')}`); continue; }
      if (data.found === false) { log(`  묶음 없음: ${data.why || ''}`); result.notes = [...(result.notes || []), `${w}일: ${data.why || '묶음 없음'}`]; break; }
      const byId = Object.fromEntries(cands.map((c) => [c.postId, c]));
      Object.assign(result, {
        found: true,
        window: w,
        level: data.level,
        theme: String(data.theme).trim(),
        posts: data.posts.map(String),
        titles: data.posts.map((x) => byId[String(x)].blogTitle),
        passed: Object.fromEntries(data.posts.map(String).filter((x) => byId[x].passed.length).map((x) => [x, byId[x].passed])),
        why: String(data.why || '').trim(),
        skipped: Array.isArray(data.skipped) ? data.skipped.slice(0, 12) : [],
        candidates: cands.length,
      });
      log(`  ✔ ${data.level} · ${result.theme} · ${result.posts.join(', ')}`);
      break;
    }
    if (result.found) break;
  }
  if (!result.found) log('=== 결과: 이번 회차 묶음 없음 (건너뜀) ===');
  fs.mkdirSync(path.dirname(path.resolve(OUT_FILE)), { recursive: true });
  fs.writeFileSync(path.resolve(OUT_FILE), JSON.stringify(result, null, 1), 'utf8');
  log(`저장: ${OUT_FILE}`);
}

module.exports = { passedDeadlines };
if (require.main === module) main().catch((e) => { log(`[오류] ${e.stack || e.message}`); process.exit(1); });
