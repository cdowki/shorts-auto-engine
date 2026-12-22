// tts-make.js — 긴 영상·숏폼 내레이션 음성 만들기 (구글 클라우드 Text-to-Speech, 쇼츠창 2026-11-02)
//
// 키: 환경 변수 TTS_API_KEY(서버), 없으면 이 폴더의 .env 에서 TTS_API_KEY 한 줄만 읽습니다. 키 값은 화면·기록 어디에도 찍지 않습니다.
//     (구글 클라우드 newsscript 프로젝트의 '음성-긴영상' 키 — Cloud Text-to-Speech API 하나만 쓰도록 제한됨)
// 요금: Chirp 3 HD·Neural2 는 매달 100만 글자까지 무료. 실행할 때마다 보낸 글자 수를 기록에 남깁니다.
//
// 실행 (C:\shorts-clip\longform 에서)
//   node tts-make.js --sample
//       한국어 목소리 목록을 받아 남녀 고급 목소리 몇 개로 같은 문장을 읽혀 samples_<시각>\ 에 mp3로 저장
//   node tts-make.js --scenes scenes_20261030_r1.json --voice ko-KR-Chirp3-HD-Charon [--rate 1.0] [--no-split] [--only 6]
//       장면표의 장면마다 문장을 쉼표(,)에서 나눠 구절마다 mp3를 만들어 tts_<글번호>_<목소리>_r<빠르기>_p\ 에 저장 (+ _목록.json)
//       구절 사이 쉼(0.35초)은 영상 만들 때 넣습니다. --no-split 을 붙이면 예전처럼 문장 통째로 (폴더 끝 _p 없음)
//       (11/3 비광도기 결정: 쉼표에서 끊어 읽기 — D 방식)
//
// 기록: logs\tts_<시각>.txt (보낸 글자 수 포함)

'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');

const HERE = __dirname;
const LOG_DIR = path.join(HERE, 'logs');
const MAX_CHARS_PER_RUN = 20000;   // 한 번 실행에 보내는 글자 상한 (무료 100만 자의 2%)

const argv = process.argv.slice(2);
const pickArg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : def;
};
const DO_SAMPLE = argv.includes('--sample');
const SCENES_ARG = pickArg('--scenes', null);
const VOICE_ARG = pickArg('--voice', null);
const RATE = parseFloat(pickArg('--rate', '1.0')) || 1.0;
const SPLIT = !argv.includes('--no-split');
const ONLY = String(pickArg('--only', '')).split(',').map((x) => parseInt(x, 10)).filter((x) => x > 0);   // 예: --only 6  (그 장면만 다시 만듦, 나머지 파일·목록은 그대로)

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
const RUN = stamp();
const RUN_LOG = path.join(LOG_DIR, `tts_${RUN}.txt`);
function log(...a) {
  const line = a.join(' ');
  console.log(line);
  try { fs.appendFileSync(RUN_LOG, `${line}\r\n`, 'utf8'); } catch (e) { /* 무시 */ }
}

function readKey() {
  // 서버(깃허브)에서는 비밀 보관함 TTS_API_KEY 가 환경 변수로 들어옴 (11/4). PC는 예전처럼 .env
  if (process.env.TTS_API_KEY && process.env.TTS_API_KEY.trim()) return process.env.TTS_API_KEY.trim();
  const f = path.join(HERE, '.env');
  if (!fs.existsSync(f)) return '';
  const txt = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
  const m = txt.match(/^\s*TTS_API_KEY\s*=\s*(\S+)\s*$/m);
  return m ? m[1].replace(/^["']|["']$/g, '') : '';
}
const KEY = readKey();

// 키는 주소에 넣지 않고 머리글(X-Goog-Api-Key)로 보냅니다 — 오류가 나도 주소에 키가 찍히지 않게
function call(method, apiPath, body) {
  return new Promise((resolve) => {
    const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = https.request({
      host: 'texttospeech.googleapis.com', path: apiPath, method,
      headers: Object.assign({ 'X-Goog-Api-Key': KEY }, data ? { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length } : {}),
      timeout: 60000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (e) { /* 아래 */ }
        resolve({ status: res.statusCode, json, raw: raw.slice(0, 400) });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, json: null, raw: '시간 초과(60초)' }); });
    req.on('error', (e) => resolve({ status: 0, json: null, raw: String(e.message || e) }));
    if (data) req.write(data);
    req.end();
  });
}
function errText(r) {
  const m = r.json && r.json.error ? `${r.json.error.status || ''} ${r.json.error.message || ''}` : r.raw;
  return `HTTP ${r.status} ${String(m).replace(/\s+/g, ' ').slice(0, 300)}`;
}

let sentChars = 0;
async function synth(text, voice, outFile) {
  if (sentChars + text.length > MAX_CHARS_PER_RUN) throw new Error(`한 번 실행 글자 상한(${MAX_CHARS_PER_RUN}자)을 넘어 멈춥니다`);
  const body = {
    input: { text },
    voice: { languageCode: 'ko-KR', name: voice },
    audioConfig: { audioEncoding: 'MP3', speakingRate: RATE, sampleRateHertz: 24000 },
  };
  // 12/22: 구글 음성이 가끔 503(잠시 사용 불가)을 줌 — 5xx·시간 초과면 5·15·30초 쉬고 3번까지 다시 (글자 수는 성공한 1번만 셈)
  let r = await call('POST', '/v1/text:synthesize', body);
  for (const wait of [5, 15, 30]) {
    if (!(r.status === 0 || r.status === 429 || r.status >= 500)) break;
    log(`    (음성 서버 ${r.status} — ${wait}초 뒤 다시)`);
    // eslint-disable-next-line no-await-in-loop
    await new Promise((res) => setTimeout(res, wait * 1000));
    // eslint-disable-next-line no-await-in-loop
    r = await call('POST', '/v1/text:synthesize', body);
  }
  sentChars += text.length;
  if (r.status !== 200 || !r.json || !r.json.audioContent) throw new Error(errText(r));
  fs.writeFileSync(outFile, Buffer.from(r.json.audioContent, 'base64'));
  return fs.statSync(outFile).size;
}

// 렌더러와 같은 기준으로 문장을 나눕니다 (마침표·물음표·느낌표 뒤)
function sentences(txt) {
  return String(txt || '').trim().split(/(?<=[.?!])\s+/).filter(Boolean);
}

// 큰 숫자를 한글 읽기로 바꿈 — 음성에만 씀(자막·_목록.json의 글은 숫자 그대로)
// 11/3 비광도기님 지적: 구글 음성이 "144,372원"을 "백사십사 삼백칠십이원"으로 읽음
// 바꾸는 것: 쉼표가 든 숫자(144,372 · 1,500)와 쉼표 없는 1만 이상 정수. 30% · 2025년 · 3만 원 같은 짧은 숫자는 그대로
const DIGIT = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
function sinoUnder10000(n) {
  let out = '';
  [[1000, '천'], [100, '백'], [10, '십'], [1, '']].forEach(([u, name]) => {
    const d = Math.floor(n / u) % 10;
    if (d === 0) return;
    out += (d === 1 && name ? '' : DIGIT[d]) + name;
  });
  return out;
}
function sino(n) {
  if (n === 0) return '영';
  const parts = [];
  [[1e12, '조'], [1e8, '억'], [1e4, '만'], [1, '']].forEach(([u, name]) => {
    const g = Math.floor(n / u) % 10000;
    if (g === 0) return;
    parts.push((g === 1 && name === '만' ? '' : sinoUnder10000(g)) + name);
  });
  return parts.join(' ');
}
// 소수·퍼센트를 한글 읽기로 — "74.7" → "칠십사 점 칠", "96.0" → "구십육" (12/15 쇼츠창)
function readNum(str) {
  const [ip, dp = ''] = String(str).replace(/,/g, '').split('.');
  const n = parseInt(ip, 10);
  let out = Number.isSafeInteger(n) ? sino(n) : ip;
  const d = dp.replace(/0+$/, '');
  if (d) out += ` 점 ${d.split('').map((c) => (c === '0' ? '영' : DIGIT[Number(c)])).join('')}`;
  return out;
}
// 숫자 사이 점 읽기 (12/16 쇼츠창, 비광도기님 승인 "넣고 다른 경우가 발생하면 추가하자")
// 20261215_r2 음성 대조에서 "5·18"이 "오 십팔"로 읽힘 → 가운뎃점(·)과 마침표(.)를 경우별로 나눠 읽음. 자막은 그대로
const MONTH_KO = { 6: '유', 10: '시' };
// 역사 사건 이름 — 가운뎃점이면 늘, 마침표면 뒤에 사건 낱말이 올 때만. 10·26은 읽는 법이 갈려 날짜로 읽음
const EVENTS = {
  '2·28': '이이팔', '3·1': '삼일', '3·15': '삼일오', '4·3': '사삼', '4·16': '사일육', '4·19': '사일구', '5·16': '오일육', '5·18': '오일팔',
  '6·10': '육십', '6·15': '육일오', '6·25': '육이오', '6·29': '육이구', '8·15': '팔일오', '10·26': '시월 이십육일', '12·12': '십이십이',
};
const EVENT_WORD = '(?:민주|혁명|전쟁|사변|사태|사건|의거|항쟁|선언|광복|운동|절|참사|정변|기념|묘역|유공|부상|희생|정신|당시|이후|이전)';
const COUNTER_AFTER = '(?:등|인|월|일|년|개|호|급|대|세|위|차|단계|명|회|번|시|층|학년|분기|%|퍼센트|배|억|만|원|천)';
function digitsKo(s) { return String(s).split('').map((c) => (c === '0' ? '공' : DIGIT[Number(c)])).join(''); }
function monthKo(m) { return MONTH_KO[m] || sino(m); }
function readDots(text) {
  let t = String(text).replace(/[ㆍ‧∙]/g, '·');
  // ① 역사 사건 이름
  t = t.replace(new RegExp(`(?<![\\d.·])(\\d{1,2})·(\\d{1,2})(?![\\d·])(?!\\s*${COUNTER_AFTER})`, 'g'), (m, a, b) => EVENTS[`${a}·${b}`] || m);
  t = t.replace(new RegExp(`(?<![\\d.·])(\\d{1,2})\\.(\\d{1,2})(?![\\d.])(?=\\s*${EVENT_WORD})`, 'g'), (m, a, b) => EVENTS[`${a}·${b}`] || m);
  // ② 가운뎃점으로 이은 숫자
  t = t.replace(/(?<![\d.])\d+(?:·\d+)+(?![\d.])(\s*(?:년대|대|세))?/g, (m, unit) => {
    const nums = m.replace(unit || '', '').split('·');
    const u = unit || '';
    if (u && nums.every((x) => /^[1-9]0$/.test(x))) return `${nums.map((x, i) => (i > 0 && x[0] === '6' ? '륙' : DIGIT[Number(x[0])])).join('')}십${u.trim()}`;   // 50·60대 → 오륙십대
    if (nums.some((x) => x.length >= 3)) return nums.map(digitsKo).join(' ') + u;                                                // 129·1355 → 일이구 일삼오오
    const ko = nums.map((x) => sino(parseInt(x, 10)));
    return (nums.every((x) => x.length === 1) ? ko.join('') : ko.join(' ')) + u;                                                 // 3·4등 → 삼사등 · 11·12월 → 십일 십이월
  });
  // ③ 마침표: 전화번호(점 두 개) → 날짜(네 자리 연도) → 연도 없는 날짜(까지·부터·~ 앞)
  t = t.replace(/(?<![\d.])(\d{2,4})\.(\d{3,4})\.(\d{4})(?![\d.])/g, (m, a, b, c) => [a, b, c].map(digitsKo).join(' '));
  t = t.replace(/(?<![\d.])((?:19|20)\d{2})\.(\d{1,2})(?:\.(\d{1,2}))?\.?(?![\d])/g, (m, y, mo, d) => {
    const M = parseInt(mo, 10); const D = d ? parseInt(d, 10) : 0;
    if (M < 1 || M > 12 || D > 31) return m;
    return `${sino(parseInt(y, 10))}년 ${monthKo(M)}월${D ? ` ${sino(D)}일` : ''}${d && /\.$/.test(m) ? '.' : ''}`;   // 끝 마침표(문장 끝)는 남김
  });
  t = t.replace(/(?<![\d.])(\d{1,2})\.(\d{1,2})(?![\d.])(?=\s*(?:까지|부터|~|\())/g, (m, mo, d) => {
    const M = parseInt(mo, 10); const D = parseInt(d, 10);
    return M >= 1 && M <= 12 && D >= 1 && D <= 31 ? `${monthKo(M)}월 ${sino(D)}일` : m;
  });
  return t;
}
function speakable(text) {
  // 12/15 쇼츠창(비광도기님 승인): 20261214_r3에서 "74.7%가" 뒤 소리가 한 번 더 붙고 "96.0%"·"52.0%"가 이상하게 들리고
  // "8.1%p"를 "퍼센트 피"로 읽음(비광도기님 들어 보고 지적 · longform/asr/20261214_r3.txt) → 퍼센트·소수를 글자로 풀어 읽힘.
  // 가운뎃점(근로·사업소득)은 띄어 읽게. 자막은 그대로
  // 12/16: 숫자 사이 점(5·18 · 3·4등 · 2026.12.16 · 15.4)은 readDots와 아래 소수 규칙이 먼저 처리
  return readDots(text)
    .replace(/·/g, ' ')
    .replace(/(\d[\d,]*(?:\.\d+)?)\s*%p(?![A-Za-z])/g, (m, n) => `${readNum(n)} 퍼센트포인트`)
    .replace(/(\d[\d,]*(?:\.\d+)?)\s*%/g, (m, n) => `${readNum(n)} 퍼센트`)
    .replace(/(\d[\d,]*\.\d+)(?=\s*퍼센트)/g, (m, n) => readNum(n))
    .replace(/(?<![\d.])(\d[\d,]*)\.(\d+)(?![\d.])/g, (m, ip, dp) => {   // 나머지 소수는 쓴 대로: 5.4억 → 오 점 사 억 · 1.0 → 일 점 영
      const n = parseInt(ip.replace(/,/g, ''), 10);
      return Number.isSafeInteger(n) ? `${sino(n)} 점 ${dp.split('').map((c) => (c === '0' ? '영' : DIGIT[Number(c)])).join('')}` : m;
    })
    .replace(/\d{1,3}(?:,\d{3})+(?!\.\d)|\d{5,}(?![.,]\d)/g, (m) => {
      const n = parseInt(m.replace(/,/g, ''), 10);
      return Number.isSafeInteger(n) ? sino(n) : m;
    });
}

// 쉼표 뒤에서 구절로 나눔 (쉼표는 구절 끝에 그대로 둠)
// 장면표의 say: 목소리로 읽을 글만 바꾸는 규칙 [찾을 글(정규식), 바꿀 글, (장면 번호 목록)] — 자막은 원래 글 그대로 (12/22 비광도기님, 묶음 영상 발음 교정)
// 읽기 사전(12/22): 모든 영상(긴 영상·묶음·쇼츠)에 쓰는 목소리 교정 규칙 — 자막은 그대로. 새로 틀린 발음이 나오면 이 파일에 한 줄씩 더함
const READ_DICT = (() => {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(HERE, '읽기사전.json'), 'utf8').replace(/^\uFEFF/, ''));
    return (Array.isArray(d.rules) ? d.rules : []).filter((r) => Array.isArray(r) && r.length >= 2).map((r) => [r[0], r[1]]);
  } catch (e) { return []; }
})();
function sayFix(text, sceneNo, rules) {
  let out = String(text);
  (Array.isArray(rules) ? rules : []).forEach((r) => {
    if (!Array.isArray(r) || r.length < 2) return;
    if (Array.isArray(r[2]) && !r[2].includes(sceneNo)) return;
    try { out = out.replace(new RegExp(r[0], 'g'), r[1]); } catch (e) { /* 잘못된 규칙은 건너뜀 */ }
  });
  return out;
}
function phrases(sent) {
  return SPLIT ? sent.split(/(?<=,)\s+/).filter(Boolean) : [sent];
}

async function sampleMode() {
  log('=== tts-make — 목소리 듣기 견본 ===');
  const r = await call('GET', '/v1/voices?languageCode=ko-KR', null);
  if (r.status !== 200 || !r.json) { log(`[중단] 목소리 목록을 못 받았습니다: ${errText(r)}`); process.exit(1); }
  const voices = (r.json.voices || []).filter((v) => (v.languageCodes || []).includes('ko-KR'));
  const list = voices.map((v) => `${v.name}\t${v.ssmlGender}`).sort();
  fs.writeFileSync(path.join(LOG_DIR, `voices_ko_${RUN}.txt`), list.join('\r\n'), 'utf8');
  log(`한국어 목소리 ${voices.length}개 (목록: logs\\voices_ko_${RUN}.txt)`);
  const chirpM = voices.filter((v) => /Chirp3-HD/.test(v.name) && v.ssmlGender === 'MALE').map((v) => v.name).sort().slice(0, 4);
  const chirpF = voices.filter((v) => /Chirp3-HD/.test(v.name) && v.ssmlGender === 'FEMALE').map((v) => v.name).sort().slice(0, 4);
  const neural = voices.filter((v) => /Neural2/.test(v.name)).map((v) => v.name).sort();
  const pick = [...chirpM, ...chirpF, ...neural];
  if (pick.length === 0) { log('[중단] 고급(Chirp3-HD)·중급(Neural2) 한국어 목소리를 못 찾았습니다'); process.exit(1); }
  const text = '퇴직하면서 회사가 IRP 계좌를 알려 달라고 하셨나요? 결론부터 말씀드리면, 퇴직금을 받은 날부터 60일 안에 IRP에 넣으면 퇴직소득세를 미룰 수 있습니다.';
  const dir = path.join(HERE, `samples_${RUN}`);
  fs.mkdirSync(dir, { recursive: true });
  let ok = 0;
  for (let i = 0; i < pick.length; i += 1) {
    const v = pick[i];
    const g = (voices.find((x) => x.name === v) || {}).ssmlGender || '';
    const name = `${String(i + 1).padStart(2, '0')}_${g === 'MALE' ? '남' : g === 'FEMALE' ? '여' : '?'}_${v}.mp3`;
    try {
      // eslint-disable-next-line no-await-in-loop
      const size = await synth(text, v, path.join(dir, name));
      ok += 1;
      log(`  ${name} … 완료 ${Math.round(size / 1024)}KB`);
    } catch (e) {
      log(`  ${name} … 실패 — ${e.message}`);
    }
  }
  log(`=== 결과: ${ok}/${pick.length}개 · 보낸 글자 ${sentChars}자 · 폴더 ${dir} ===`);
}

async function scenesMode() {
  if (!VOICE_ARG) { log('[중단] --voice 목소리이름 을 붙여 주십시오 (예: ko-KR-Chirp3-HD-Charon)'); process.exit(2); }
  const file = path.isAbsolute(SCENES_ARG) ? SCENES_ARG : path.join(HERE, SCENES_ARG);
  if (!fs.existsSync(file)) { log(`[중단] 장면표가 없습니다: ${file}`); process.exit(2); }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  // 폴더 이름표: 예전 장면표(scenes_20261030_r1.json)는 파일 이름에서, 자동 장면표(jobs\<번호>\scenes.json · short.json)는 글 번호에서
  const base = path.basename(file, '.json');
  const postId = data.post || path.basename(path.dirname(file));
  const tag = base === 'scenes' ? postId : base === 'short' ? `short_${postId}` : base.replace(/^scenes_/, '');
  const dir = path.join(HERE, `tts_${tag}_${VOICE_ARG}_r${RATE}${SPLIT ? '_p' : ''}`);
  fs.mkdirSync(dir, { recursive: true });
  log(`=== tts-make — 장면 음성 · ${path.basename(file)} · ${VOICE_ARG} · 빠르기 ${RATE} · ${SPLIT ? '쉼표에서 나눔' : '문장 통째'} ===`);
  const manifest = { scenes: path.basename(file), voice: VOICE_ARG, rate: RATE, split: SPLIT, made: RUN, items: [] };
  let fail = 0;
  for (let si = 0; si < data.scenes.length; si += 1) {
    if (ONLY.length && !ONLY.includes(si + 1)) continue;
    const sc = data.scenes[si];
    const ss = sentences(sc.narration);
    let stop = false;
    for (let k = 0; k < ss.length && !stop; k += 1) {
      const ps = phrases(ss[k]);
      for (let q = 0; q < ps.length; q += 1) {
        const name = `scene_${String(si + 1).padStart(2, '0')}_${String(k + 1).padStart(2, '0')}${SPLIT ? `_${String(q + 1).padStart(2, '0')}` : ''}.mp3`;
        try {
          // eslint-disable-next-line no-await-in-loop
          const said = speakable(sayFix(ps[q], si + 1, [...READ_DICT, ...(Array.isArray(data.say) ? data.say : [])]));
          const size = await synth(said, VOICE_ARG, path.join(dir, name));
          manifest.items.push({ scene: si + 1, n: k + 1, p: q + 1, last: q === ps.length - 1, file: name, text: ps[q], ...(said !== ps[q] ? { said } : {}) });
          log(`  ${name} … ${Math.round(size / 1024)}KB · ${ps[q].length}자${said !== ps[q] ? ` · 읽기: ${said}` : ''}`);
        } catch (e) {
          fail += 1;
          log(`  ${name} … 실패 — ${e.message}`);
          if (/상한/.test(e.message)) { stop = true; break; }
        }
      }
    }
  }
  if (ONLY.length) {
    // 고른 장면만 새로 만들었으면, 나머지 장면 목록은 예전 _목록.json 것을 그대로 이어 붙임
    const old = path.join(dir, '_목록.json');
    if (fs.existsSync(old)) {
      const prev = JSON.parse(fs.readFileSync(old, 'utf8'));
      const keep = (prev.items || []).filter((it) => !ONLY.includes(it.scene));
      manifest.items = [...keep, ...manifest.items].sort((x, y) => x.scene - y.scene || x.n - y.n || (x.p || 1) - (y.p || 1));
      log(`  --only ${ONLY.join(',')}: 나머지 장면 ${keep.length}개 파일은 그대로 둠`);
    }
  }
  fs.writeFileSync(path.join(dir, '_목록.json'), JSON.stringify(manifest, null, 2), 'utf8');
  log(`=== 결과: 파일 ${manifest.items.length}개 · 실패 ${fail} · 보낸 글자 ${sentChars}자 · 폴더 ${dir} ===`);
  process.exit(fail ? 2 : 0);
}

(async () => {
  if (!KEY) { log('[중단] TTS_API_KEY 가 없습니다 (PC는 .env 줄, 서버는 비밀 보관함)'); process.exit(2); }
  log(`시작: ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false })} KST (키 길이 ${KEY.length}자 — 값은 찍지 않음)`);
  if (DO_SAMPLE) await sampleMode();
  else if (SCENES_ARG) await scenesMode();
  else log('사용법: node tts-make.js --sample  또는  node tts-make.js --scenes 장면표.json --voice 목소리이름 [--rate 1.0] [--no-split]');
})();
