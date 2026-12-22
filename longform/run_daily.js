// run_daily.js — 긴 영상(유튜브 1~3분) 서버 묶음 실행 (쇼츠창 2026-11-04)
//
// 깃허브 Actions(.github/workflows/longform.yml)가 매일 한 번 부름. PC는 쓰지 않음.
//   1) 쇼츠 GAS에 "긴 영상으로 만들 글 목록"을 본문과 함께 받음 (longform_jobs, with_body — 54초쯤 걸려 5분까지 기다림)
//   2) 시작일(START_ID, 기본 20261105) 이후 글 · 아직 안 만든 글 · 본문이 온 글만 (오래된 것부터, 한 번에 MAX_POSTS편까지)
//   3) 글마다: scene-make.js(창고에서 그림 고르기, 클로드 구독) → tts-make.js(목소리) → render_preview.py(영상)
//   4) 영상은 이 저장소 릴리스(longform-<글번호>)에 올려 주소를 만듦
//   4-b) 유튜브 업로드 (11/5 추가) — 스위치 YT_UPLOAD: '1' 켬 · 'dry' 시험(열쇠만 확인, 올리지 않음) · 그 밖 끔(그림자 운행)
//        제목 = 같은 글의 쇼츠 제목(시트 D열, 9/14 규칙을 거친 것) · 바로 공개 · AI 표시 켬 (11/5 비광도기님 결정)
//        막는 조건: 장면표가 3번째 시도에야 통과(11/9부터 — 2번째까지는 올림) · 그림 분위기 검사(11/26 — 대체 그림 2장 막기 대신) · 쇼츠 제목 없음 · 이미 올린 글 · 한 번에 YT_MAX편 넘음
//   5) 결과를 GAS longform_result로 보내 "[긴 영상] …" 메일 한 통
//   6) 기록: done.json(만든 글) · 창고_사용기록.json · 창고_부족기록.json · jobs/<글>/scenes.json — 저장소 저장은 워크플로가 함
//
// 실행: node longform/run_daily.js [--only 20261105_r1] [--max 4] [--no-mail]
// 손 올리기(11/26 추가, 마무리 #4): UPLOAD_IDS=20261109_r1,20261121_r3 — 이미 만든 영상(릴리스 longform-<글번호>)을 내려받아
//   막는 조건(대체 그림 등) 없이 유튜브에 올림. 비광도기님이 화면으로 보고 고른 글만 넣음. 새로 만들지 않음
// 부르는 곳(11/5~): 쇼츠 GAS가 매일 10시대 repository_dispatch "longform_daily" · 예비로 깃허브 예약 11:37 KST(할 일 없으면 메일 없음)
// 비밀값(환경 변수): CALLBACK_URL · CALLBACK_SECRET · TTS_API_KEY · CLAUDE_CODE_OAUTH_TOKEN · GH_TOKEN · GH_REPOSITORY
//   + 유튜브(yt_upload.py): GOOGLE_OAUTH_CLIENT_ID · GOOGLE_OAUTH_CLIENT_SECRET · YOUTUBE_REFRESH_TOKEN
//   값은 화면·기록·메일 어디에도 찍지 않음
// 끝 코드: 0 = 정상(만든 글 0편 포함) · 1 = 글 일부/전부 실패 · 2 = 목록을 못 받음

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const argv = process.argv.slice(2);
const pickArg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : def;
};
const ONLY = pickArg('--only', process.env.ONLY_POST || '') || '';
const MAX_POSTS = Number(pickArg('--max', process.env.MAX_POSTS || '4')) || 4;
const NO_MAIL = argv.includes('--no-mail');
const UPLOAD_IDS = String(pickArg('--upload', process.env.UPLOAD_IDS || '') || '').split(/[\s,]+/).filter((x) => /^\d{8}_r\d+$/.test(x));   // 손 올리기 (11/26)
const BUNDLE_POSTS = String(pickArg('--bundle', process.env.BUNDLE_POSTS || '') || '').split(/[\s,]+/).filter((x) => /^\d{8}_r\d+$/.test(x));   // 묶음 영상 (12/22)
const BUNDLE_ID = (String(pickArg('--bundle', process.env.BUNDLE_POSTS || '') || '').match(/\bbundle_\d{8}_\d+\b/) || [''])[0];   // video 단계: 이미 만든 묶음 장면표 이름 (예: bundle_20261222_1)
const BUNDLE_STAGE = String(process.env.BUNDLE_STAGE || 'script').trim();   // script = 대본만 · video = 영상까지(12/22 2단계에서 만듦)
const RUN_EVENT = process.env.RUN_EVENT || '';                 // schedule = 예비 예약 실행 (11/5 — 본 실행은 GAS가 부름)
const START_ID = process.env.START_ID || '20261105';     // 이 날짜(글 번호 앞 8자리)부터 만듦 — 그 앞 밀린 글은 건너뜀 (11/4 비광도기님 확인)
const VOICE = 'ko-KR-Chirp3-HD-Algieba';
const RATE = '0.95';
const DONE_FILE = path.join(HERE, 'done.json');
const MAX_FAILS = 2;                                       // 같은 글이 이만큼 실패하면 더 시도하지 않음
const GAS_TIMEOUT_MS = 5 * 60 * 1000;
const YT_MODE = String(process.env.YT_UPLOAD || '0').trim();   // '1' 켬 · 'dry' 시험 · 그 밖 끔
const YT_ON = YT_MODE === '1' || YT_MODE === 'dry';
const YT_MAX = 3;                                          // 한 번 실행에 유튜브로 보내는 편수 상한(하루 사용 한도 때문)
let ytSent = 0;

function kstNow() {
  return new Date(Date.now() + 9 * 3600000).toISOString().replace('T', ' ').slice(0, 16);
}
const RUN = kstNow().replace(/[-: ]/g, '').slice(0, 12);    // 예: 202611051617
function log(...a) { console.log(`[${kstNow().slice(11)}]`, ...a); }
function readJson(file, def) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch (e) { return def; }
}

// ── GAS ─────────────────────────────────────────
async function gas(payload, timeoutMs) {
  const url = process.env.CALLBACK_URL;
  const secret = process.env.CALLBACK_SECRET;
  if (!url || !secret) throw new Error('CALLBACK_URL / CALLBACK_SECRET 비밀값이 없습니다');
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret, ...payload }),
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`GAS 응답을 읽지 못함 [${res.status}] ${text.slice(0, 160)}`); }
  if (!data.ok) throw new Error(`GAS가 거절함: ${data.error || text.slice(0, 160)}`);
  return data;
}

// ── 깃허브 릴리스 (영상 공개 주소) ──────────────────────
async function gh(method, url, body, headers) {
  const token = process.env.GH_TOKEN;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(headers || {}),
    },
    body,
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* 무시 */ }
  return { status: res.status, data, text };
}
// 릴리스 올리기 — 네트워크 오류(11/6 EPIPE로 실행 전체가 멈춤)가 나도 실행을 멈추지 않고 3번까지 다시 시도 (11/6)
async function uploadRelease(file, postId, title) {
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await uploadReleaseOnce(file, postId, title, attempt);
      if (r.url) return attempt > 1 ? { url: r.url, note: `릴리스 ${attempt}번째에 올라감 (앞 실패: ${last})` } : r;
      last = r.note;
    } catch (e) {
      last = `네트워크 오류 ${(e.cause && e.cause.code) || e.message}`;
    }
    if (attempt < 3) {
      log(`  릴리스 올리기 다시 시도 (${attempt}/3 실패: ${String(last).slice(0, 100)})`);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((res) => setTimeout(res, 15000));
    }
  }
  return { url: '', note: `영상 올리기 3번 실패 — ${last}` };
}
async function uploadReleaseOnce(file, postId, title, attempt) {
  const repo = process.env.GH_REPOSITORY;
  if (!process.env.GH_TOKEN || !repo) return { url: '', note: 'GH_TOKEN/GH_REPOSITORY 없음 — 릴리스 건너뜀' };
  const api = `${process.env.GH_API || 'https://api.github.com'}/repos/${repo}`;   // GH_API는 시험용(가짜 서버)
  const tag = `longform-${postId}`;
  let rel = await gh('GET', `${api}/releases/tags/${tag}`);
  if (rel.status === 404) {
    rel = await gh('POST', `${api}/releases`, JSON.stringify({
      tag_name: tag, name: `긴 영상 ${postId} — ${String(title).slice(0, 60)}`,
      body: '긴 영상(유튜브 1~3분) 자동 제작 결과 — 그림자 운행 확인용', draft: false, prerelease: false,
    }), { 'Content-Type': 'application/json' });
  }
  if (rel.status >= 300 || !rel.data || !rel.data.upload_url) return { url: '', note: `릴리스 만들기 실패 [${rel.status}] ${rel.text.slice(0, 120)}` };
  const name = `${postId}_${RUN}${attempt > 1 ? `_${attempt}` : ''}.mp4`;   // 다시 시도 때는 이름을 바꿔 '이미 있음' 거절을 피함
  const up = await gh('POST', `${rel.data.upload_url.split('{')[0]}?name=${encodeURIComponent(name)}`, fs.readFileSync(file), { 'Content-Type': 'video/mp4' });
  if (up.status >= 300 || !up.data) return { url: '', note: `영상 올리기 실패 [${up.status}] ${up.text.slice(0, 120)}` };
  return { url: up.data.browser_download_url || '', note: '' };
}

// ── 한 단계 실행 ─────────────────────────────────────
function step(label, cmd, args, opts) {
  const started = Date.now();
  log(`▶ ${label}`);
  const r = spawnSync(cmd, args, { cwd: HERE, stdio: 'inherit', timeout: (opts && opts.timeoutMs) || 20 * 60 * 1000, env: { ...process.env, ...((opts && opts.env) || {}) } });
  const sec = Math.round((Date.now() - started) / 1000);
  const ok = r.status === 0;
  log(`${ok ? '✓' : '✘'} ${label} — ${sec}초${ok ? '' : ` (끝 코드 ${r.status}${r.error ? ` · ${r.error.message}` : ''}${r.signal ? ` · ${r.signal}` : ''})`}`);
  return { ok, sec, code: r.status };
}
function lastLogLines(prefix, n) {
  // scene_*.txt / tts_*.txt 중 가장 최근 것의 끝 몇 줄 (실패 이유를 메일에 넣으려고)
  const dir = path.join(HERE, 'logs');
  if (!fs.existsSync(dir)) return '';
  const f = fs.readdirSync(dir).filter((x) => x.startsWith(prefix)).sort().pop();
  if (!f) return '';
  return fs.readFileSync(path.join(dir, f), 'utf8').split(/\r?\n/).filter(Boolean).slice(-n).join('\n');
}
function duration(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  return Math.round(Number(String(r.stdout).trim()) || 0);
}

// ── 그림 분위기 검사 (11/26, 마무리 #4) ─────────────────────
// "대체 그림 2장 이상이면 막기"를 없애는 대신: 기쁜 그림이 사고·처벌 같은 내용에, 무거운 그림(응급실·압류 등)이 맞지 않는 내용에 붙으면 막음.
// 지난 36편으로 맞춰 봄(11/26) — 걸린 것 1편(11/14 r2 수술실 앞 기다림 = 심사 결과 기다림)
const HAPPY = { A04: '엄지 척', A10: 'OK 손', B03: '벤치 미소', B04: '하이파이브', B15: '나란히 엄지 척', D01: '통장 입금 미소', D09: '퇴직 꽃다발', F08: '환급 웃음', J03: '자녀 결혼 축하', K06: '복권 긁기', L08: '박수' };
const BAD_WORDS = /사망|숨지|숨진|중대재해|사고|처벌|징역|벌금|해고|압류|사기|파산|폭언|협박|연체/;
const HEAVY = { E04: /입원|병원|요양|치료|질병|간병/, E05: /응급|사고|119/, E11: /수술|입원|의료비|요양|치료|진료|검진|병원|검사|치매/, K05: /압류|체납|빚|채무|연체/, C11: /경찰|신고|고소|범죄|사기|진술|징역|처벌|협박|폭언|피해/, I08: /폐업|가게|자영업|사업|소상공/, J13: /혼자|고독|외로|1인|독거|소득|공백|비게|끊/ };
const HEAVY_NAME = { E04: '병상 입원', E05: '응급실', E11: '수술실 앞 기다림', K05: '압류 서류 걱정', C11: '경찰 진술', I08: '문 닫은 가게', J13: '혼자 쓸쓸히' };
function toneCheck(scenes) {
  const bad = [];
  (scenes || []).forEach((s) => {
    const n = String(s.narration || '');
    if (HAPPY[s.img] && BAD_WORDS.test(n)) bad.push(`${s.no}번 장면 기쁜 그림(${HAPPY[s.img]})에 "${(n.match(BAD_WORDS) || [''])[0].trim()}" 내용`);
    if (HEAVY[s.img] && !HEAVY[s.img].test(n)) bad.push(`${s.no}번 장면 무거운 그림(${HEAVY_NAME[s.img]})이 내용과 안 맞음`);
  });
  return bad.length ? `그림 분위기 검사 걸림 — ${bad.join(' · ')} — 올리지 않음` : '';
}

// ── 유튜브 ──────────────────────────────────────
function ytBlock(out, job, prev) {
  // 올리지 않을 이유를 돌려줌. 빈 글자면 올림
  if (!YT_ON) return '꺼짐(그림자 운행)';
  if (prev && prev.youtube) return `이미 올린 글 — ${prev.youtube}`;
  // 11/9 비광도기님: 2번째 시도 통과까지 올림 — 막힌 3편의 첫 시도 탈락이 모두 표기 실수(연도 줄임·점 날짜·구절 길이)였고, 2번째도 같은 검사 전체를 통과함
  if (!(out.tries >= 1 && out.tries <= 2)) return `장면표가 ${out.tries}번째에야 통과 — 올리지 않음(2번째까지만 올림)`;
  // 11/26 비광도기님 승인: "대체 그림 2장 이상이면 막기" 없앰 — 막힌 7편을 확인해 보니 대체 그림은 옆 사람 그림뿐이고 숫자 표·자막은 맞았음. 대신 그림 분위기 검사
  if (out.tone) return out.tone;
  if (!String(job.shortsTitle || '').trim()) return '쇼츠 제목(시트 D열)이 없음 — 올리지 않음';
  if (ytSent >= YT_MAX) return `한 번에 ${YT_MAX}편까지 — 올리지 않음(다음 실행에서도 다시 올리지는 않음, 손 실행 필요)`;
  return '';
}
function ytUpload(mp4, job) {
  const id = job.postId;
  const title = String(job.shortsTitle).trim();
  const descFile = path.join(HERE, 'jobs', id, 'yt_desc.txt');
  fs.writeFileSync(descFile, `${title}\n\n블로그 글을 바탕으로 정리한 설명 영상입니다.\n영상 속 그림과 목소리는 AI로 만들었습니다.\n`, 'utf8');
  const args = ['yt_upload.py', '--file', mp4, '--title', title, '--desc-file', descFile];
  // 12/15 쇼츠창: 유튜브 자막도 같이 — 영상 만들 때 생긴 .srt(시각 든 자막)가 있을 때만 보냄
  // .srt가 없으면(손 올리기) 자막은 보내지 않음 — 시각 없는 대본 글은 한국어에서 유튜브가 못 받음(12/15 실측: failed · unknownFormat). 자막은 caption-fix 실행으로 따로
  const srt = mp4.replace(/\.mp4$/, '.srt');
  const hasSrt = fs.existsSync(srt);
  if (hasSrt) args.push('--srt', srt);
  if (YT_MODE === 'dry') args.push('--dry-run');
  log(`▶ ${id} 유튜브${YT_MODE === 'dry' ? ' 시험(올리지 않음)' : ' 올리기'}`);
  ytSent += 1;
  const r = spawnSync('python3', args, { cwd: HERE, encoding: 'utf8', timeout: 20 * 60 * 1000 });
  const outText = String(r.stdout || '');
  process.stdout.write(outText);
  if (r.stderr) process.stdout.write(String(r.stderr).split('\n').slice(-5).join('\n') + '\n');
  let res = null;
  try { res = JSON.parse(outText.trim().split('\n').pop()); } catch (e) { /* 아래에서 처리 */ }
  if (!res) return { url: '', note: `유튜브 결과를 못 읽음 (끝 코드 ${r.status})` };
  if (!res.ok) {
    if (/quota/i.test(res.error || '')) ytSent = YT_MAX;   // 하루 한도에 걸리면 이번 실행은 더 보내지 않음
    return { url: '', note: `유튜브 실패: ${res.error}` };
  }
  if (res.dry) return { url: '', note: '유튜브 시험 통과 — 열쇠 맞음, 올리지 않음' };
  if (!hasSrt) return { url: res.url, note: '자막은 아직 없음 — 자막 맞추기(caption-fix)로 따로 붙일 것' };
  return { url: res.url, note: res.caption && !/^자막 올림/.test(res.caption) ? res.caption : '' };
}

// ── 글 한 편 ──────────────────────────────────────
async function makeOne(job, prev) {
  const id = job.postId;
  const out = { postId: id, row: job.row, blogTitle: job.blogTitle, blogLink: job.blogLink || '', made: RUN, status: '실패' };
  const jobDir = path.join(HERE, 'jobs', id);
  fs.mkdirSync(jobDir, { recursive: true });
  const jobFile = path.join(jobDir, 'job.json');   // 본문이 들어 있어 저장소에는 저장하지 않음(워크플로가 고른 파일만 저장)
  fs.writeFileSync(jobFile, JSON.stringify({ postId: id, blogTitle: job.blogTitle, body: job.body }, null, 1), 'utf8');

  const s1 = step(`${id} 장면표(창고에서 그림 고르기)`, 'node', ['scene-make.js', '--job', jobFile], { timeoutMs: 30 * 60 * 1000 });
  if (!s1.ok) { out.reason = `장면표 실패\n${lastLogLines('scene_', 8)}`; return out; }
  const sc = readJson(path.join(jobDir, 'scenes.json'), null);
  if (!sc || !Array.isArray(sc.scenes)) { out.reason = '장면표 파일을 못 읽음'; return out; }
  out.title = sc.title;
  out.tries = sc.tries;
  out.match = { 딱맞음: 0, 비슷함: 0, 대체: 0 };
  sc.scenes.forEach((s) => { out.match[s.match] = (out.match[s.match] || 0) + 1; });
  out.alt = sc.scenes.filter((s) => s.match === '대체').map((s) => `${s.no}번 장면: 원한 그림 "${s.want}" → 쓴 그림 ${s.img} ${s.img_name}`);
  out.imgs = sc.scenes.map((s) => s.img);
  out.tone = toneCheck(sc.scenes);

  const s2 = step(`${id} 목소리`, 'node', ['tts-make.js', '--scenes', path.join('jobs', id, 'scenes.json'), '--voice', VOICE, '--rate', RATE], { timeoutMs: 15 * 60 * 1000 });
  if (!s2.ok) { out.reason = `목소리 실패\n${lastLogLines('tts_', 6)}`; return out; }
  const ttsDir = path.join(HERE, `tts_${id}_${VOICE}_r${RATE}_p`);

  fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
  const mp4 = path.join(HERE, 'out', `${id}.mp4`);
  const s3 = step(`${id} 영상 만들기`, 'python3', ['render_preview.py', path.join('jobs', id, 'scenes.json'), path.join('jobs', id, 'img'), mp4], { timeoutMs: 40 * 60 * 1000, env: { TTS: ttsDir, WIDE: '1' } });   // 긴 영상은 가로(16:9) — 세로 3분 이하는 쇼츠로 분류돼 시청 시간에 안 들어감 (11/6)
  if (!s3.ok || !fs.existsSync(mp4)) { out.reason = '영상 만들기 실패 (깃허브 실행 기록을 보십시오)'; return out; }
  out.sec = duration(mp4);
  out.mb = Math.round((fs.statSync(mp4).size / 1048576) * 10) / 10;
  out.minutes = Math.round((s1.sec + s2.sec + s3.sec) / 6) / 10;

  const rel = await uploadRelease(mp4, id, out.title);
  out.video = rel.url;
  if (rel.note) out.note = rel.note;
  out.status = rel.url ? '만듦' : '만듦(주소 없음)';

  out.youtube = (prev && prev.youtube) || '';
  const block = ytBlock(out, job, prev);
  if (block) {
    out.ytNote = block;
  } else {
    const yt = ytUpload(mp4, job);
    out.youtube = yt.url;
    out.ytNote = yt.note;
    if (yt.url) out.ytNew = true;
  }
  return out;
}

// ── 손 올리기 (11/26, 마무리 #4) ─────────────────────────
// 릴리스에 남아 있는 영상 중 가장 최근 mp4를 내려받아 유튜브에 올림. 저장소가 공개라 내려받기에는 열쇠가 필요 없음
async function uploadOnly() {
  log(`=== 손 올리기 · ${kstNow()} KST · ${UPLOAD_IDS.join(', ')} · 유튜브 ${YT_MODE} ===`);
  const done = readJson(DONE_FILE, {});
  let jobs = [];
  try {
    const data = await gas({ action: 'longform_jobs' }, GAS_TIMEOUT_MS);
    jobs = Array.isArray(data.jobs) ? data.jobs : [];
  } catch (e) {
    log(`쇼츠 제목 목록을 못 받음: ${e.message}`);
  }
  const repo = process.env.GH_REPOSITORY;
  const api = `${process.env.GH_API || 'https://api.github.com'}/repos/${repo}`;
  const L = [`긴 영상 손 올리기 ${kstNow()} KST — 유튜브 ${YT_MODE === '1' ? '올림' : YT_MODE === 'dry' ? '시험(열쇠만 확인, 올리지 않음)' : '꺼짐'}`, ''];
  let nUp = 0;
  let nFail = 0;
  for (const id of UPLOAD_IDS) {
    const prev = done[id] || {};
    const job = jobs.find((j) => String(j.postId) === id) || {};
    const line = (t) => { L.push(`■ ${id} · ${t}`); log(`— ${id}: ${t}`); };
    if (!done[id]) { line('만든 기록(done.json)이 없음 — 건너뜀'); nFail += 1; continue; }
    if (prev.youtube) { line(`이미 올린 글 — ${prev.youtube}`); continue; }
    if (!String(job.shortsTitle || '').trim()) { line('쇼츠 제목(시트 D열)을 못 찾음 — 건너뜀'); nFail += 1; continue; }
    if (!YT_ON) { line('유튜브 스위치가 꺼져 있음 — 건너뜀'); continue; }
    if (ytSent >= YT_MAX) { line(`한 번에 ${YT_MAX}편까지(유튜브 하루 한도) — 다음 손 올리기로`); continue; }
    // eslint-disable-next-line no-await-in-loop
    const rel = await gh('GET', `${api}/releases/tags/longform-${id}`);
    const assets = (rel.data && Array.isArray(rel.data.assets) ? rel.data.assets : []).filter((a) => /\.mp4$/.test(a.name)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    if (rel.status >= 300 || !assets.length) { line(`릴리스에 영상이 없음 [${rel.status}] — 건너뜀`); nFail += 1; continue; }
    fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
    fs.mkdirSync(path.join(HERE, 'jobs', id), { recursive: true });
    const mp4 = path.join(HERE, 'out', `${id}.mp4`);
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(assets[0].browser_download_url, { redirect: 'follow', signal: AbortSignal.timeout(5 * 60 * 1000) });
      if (!res.ok) throw new Error(`[${res.status}]`);
      // eslint-disable-next-line no-await-in-loop
      fs.writeFileSync(mp4, Buffer.from(await res.arrayBuffer()));
    } catch (e) {
      line(`영상 내려받기 실패 ${e.message} — 건너뜀`); nFail += 1; continue;
    }
    log(`${id} 내려받음 ${assets[0].name} · ${Math.round(fs.statSync(mp4).size / 104857.6) / 10}MB · ${duration(mp4)}초`);
    const yt = ytUpload(mp4, { postId: id, shortsTitle: job.shortsTitle });
    if (yt.url) {
      nUp += 1;
      done[id] = { ...prev, youtube: yt.url, ytNote: `손 올리기 ${RUN} (전: ${prev.ytNote || ''})` };
      fs.writeFileSync(DONE_FILE, JSON.stringify(done, null, 1), 'utf8');
      line(`유튜브 올림 ${yt.url} · 제목 ${job.shortsTitle}`);
    } else {
      if (!/시험 통과/.test(yt.note)) nFail += 1;
      line(`${yt.note} · 영상 ${assets[0].name}`);
    }
  }
  const subject = `손 올리기 ${kstNow().slice(0, 10)} — ${YT_MODE === 'dry' ? '시험 ' : ''}유튜브 ${nUp}편 · 못 올림 ${nFail}편`;
  const text = L.join('\n');
  console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
  if (!NO_MAIL) {
    try { await gas({ action: 'longform_result', subject, text }, 60 * 1000); log('결과 메일 보냄'); } catch (e) { log(`결과 메일 실패: ${e.message}`); }
  }
  log(`=== 손 올리기 끝 — 올림 ${nUp} · 못 올림 ${nFail} ===`);
  process.exit(nFail ? 1 : 0);
}

// ── 묶음 영상 (12/22 쇼츠창, 비광도기님 승인 — 2분 영상 대신 같은 주제 글 3~4편을 6분 이상 1편으로) ──────────
// 1단계(script): GAS에서 글 본문을 받아 bundle-make.js로 장면표·대본을 만들고, 대본을 결과 메일로 보냄. 영상·유튜브는 아직 안 함
async function bundleRun() {
  if (BUNDLE_STAGE === 'video') { await bundleVideo(); return; }
  if (BUNDLE_STAGE === 'upload') { await bundleUpload(); return; }
  if (BUNDLE_STAGE === 'pick') { await bundlePick(); return; }
  log(`=== 묶음 영상 · ${kstNow()} KST · 글 ${BUNDLE_POSTS.join(', ')} · 단계 ${BUNDLE_STAGE} ===`);
  if (BUNDLE_POSTS.length < 2 || BUNDLE_POSTS.length > 4) { log('글 번호는 2~4개여야 함'); process.exit(2); }
  if (BUNDLE_STAGE !== 'script') { log(`단계 "${BUNDLE_STAGE}"는 없음 — pick(글 고르기) · script(대본) · video(영상) · upload(유튜브)만 됨`); process.exit(2); }
  let jobs = [];
  try {
    const data = await gas({ action: 'longform_jobs', with_body: true }, GAS_TIMEOUT_MS);
    jobs = Array.isArray(data.jobs) ? data.jobs : [];
  } catch (e) {
    log(`글 목록을 못 받음: ${e.message}`);
    process.exit(2);
  }
  const day = RUN.slice(0, 8);
  const jobsDir = path.join(HERE, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  let k = 1;
  while (fs.existsSync(path.join(jobsDir, `bundle_${day}_${k}`))) k += 1;
  const id = `bundle_${day}_${k}`;
  const dir = path.join(jobsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const missing = [];
  BUNDLE_POSTS.forEach((pid, i) => {
    const j = jobs.find((x) => String(x.postId) === pid);
    if (!j || typeof j.body !== 'string' || j.body.length < 300) { missing.push(pid); return; }
    const f = path.join(dir, `post_${i + 1}.json`);   // 본문이 들어 있어 저장소에는 저장하지 않음
    fs.writeFileSync(f, JSON.stringify({ postId: pid, blogTitle: j.blogTitle, blogLink: j.blogLink || '', body: j.body }, null, 1), 'utf8');
    files.push(path.relative(HERE, f));
  });
  let subject;
  let text;
  if (missing.length) {
    subject = `묶음 대본 ${kstNow().slice(0, 10)} — 실패(본문 없음 ${missing.join(', ')})`;
    text = `GAS 글 목록 ${jobs.length}편에서 본문을 못 찾은 글: ${missing.join(', ')}`;
  } else {
    const r = step(`${id} 묶음 장면표`, 'node', ['bundle-make.js', '--id', id, '--jobs', files.join(',')], { timeoutMs: 40 * 60 * 1000 });
    const md = path.join(dir, '대본.md');
    if (r.ok && fs.existsSync(md)) {
      const sc = readJson(path.join(dir, 'scenes.json'), {});
      subject = `묶음 대본 ${kstNow().slice(0, 10)} — ${sc.title || id} (장면 ${(sc.scenes || []).length}개)`;
      text = `묶음 영상 1단계: 대본만 만들었습니다(영상·유튜브는 아직 안 함).
저장소 longform/jobs/${id}/대본.md

${fs.readFileSync(md, 'utf8')}`;
    } else {
      subject = `묶음 대본 ${kstNow().slice(0, 10)} — 실패`;
      text = `묶음 장면표 실패 (${r.sec}초)
${lastLogLines('bundle_', 25)}`;
    }
  }
  console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
  if (!NO_MAIL) {
    try { await gas({ action: 'longform_result', subject, text }, 60 * 1000); log('결과 메일 보냄'); } catch (e) { log(`결과 메일 실패: ${e.message}`); }
  }
  log(`=== 묶음 대본 끝 — ${/실패/.test(subject) ? '실패' : '성공'} ===`);
  process.exit(/실패/.test(subject) ? 1 : 0);
}

// 2단계(video, 12/22): 저장소에 있는 묶음 장면표(jobs/<묶음>/scenes.json)로 목소리·영상을 만들어 릴리스에만 올림. 유튜브는 올리지 않음
function clock(sec) {
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
async function uploadAsset(tag, title, file, name, ctype) {
  const repo = process.env.GH_REPOSITORY;
  if (!process.env.GH_TOKEN || !repo) return '';
  const api = `${process.env.GH_API || 'https://api.github.com'}/repos/${repo}`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      let rel = await gh('GET', `${api}/releases/tags/${tag}`);
      if (rel.status === 404) {
        // eslint-disable-next-line no-await-in-loop
        rel = await gh('POST', `${api}/releases`, JSON.stringify({ tag_name: tag, name: title, body: '묶음 긴 영상(6분 이상) 제작 결과 — 유튜브에 올리기 전 확인용', draft: false, prerelease: false }), { 'Content-Type': 'application/json' });
      }
      if (rel.status < 300 && rel.data && rel.data.upload_url) {
        const nm = attempt > 1 ? name.replace(/(\.[a-z0-9]+)$/i, `_${attempt}$1`) : name;
        // eslint-disable-next-line no-await-in-loop
        const up = await gh('POST', `${rel.data.upload_url.split('{')[0]}?name=${encodeURIComponent(nm)}`, fs.readFileSync(file), { 'Content-Type': ctype });
        if (up.status < 300 && up.data) return up.data.browser_download_url || '';
        log(`  ${name} 올리기 실패 [${up.status}] ${String(up.text).slice(0, 120)}`);
      } else {
        log(`  릴리스 만들기 실패 [${rel.status}] ${String(rel.text).slice(0, 120)}`);
      }
    } catch (e) {
      log(`  ${name} 네트워크 오류 ${(e.cause && e.cause.code) || e.message}`);
    }
    // eslint-disable-next-line no-await-in-loop
    if (attempt < 3) await new Promise((res) => setTimeout(res, 15000));
  }
  return '';
}
async function bundleVideo() {
  const id = BUNDLE_ID;
  log(`=== 묶음 영상 2단계(영상) · ${kstNow()} KST · ${id || '(묶음 이름 없음)'} ===`);
  const fail = async (why) => {
    const subject = `묶음 영상 ${kstNow().slice(0, 10)} — 실패 ${id}`;
    console.log(`\n----- 메일 -----\n${subject}\n${why}\n----------------`);
    if (!NO_MAIL) { try { await gas({ action: 'longform_result', subject, text: why }, 60 * 1000); } catch (e) { log(`결과 메일 실패: ${e.message}`); } }
    process.exit(1);
  };
  if (!id) await fail('묶음 이름(bundle_YYYYMMDD_k)을 bundle 칸에 넣어야 합니다');
  const dir = path.join(HERE, 'jobs', id);
  const scFile = path.join(dir, 'scenes.json');
  const sc = readJson(scFile, null);
  if (!sc || !sc.bundle || !Array.isArray(sc.scenes) || !sc.scenes.length) await fail(`장면표가 없거나 묶음 장면표가 아님: jobs/${id}/scenes.json`);

  // 그림: 창고에서 장면 번호대로 복사 (img 폴더는 저장소에 저장하지 않음)
  const imgDir = path.join(dir, 'img');
  fs.mkdirSync(imgDir, { recursive: true });
  const lost = sc.scenes.filter((s) => !fs.existsSync(path.join(HERE, s.img_file))).map((s) => `${s.no}번 ${s.img_file}`);
  if (lost.length) await fail(`창고에 없는 그림: ${lost.join(', ')}`);
  sc.scenes.forEach((s) => fs.copyFileSync(path.join(HERE, s.img_file), path.join(imgDir, `scene_${String(s.no).padStart(2, '0')}.png`)));

  // 창고 기록을 지금 장면표에 맞춤 (대본 확인 때 그림을 바꿨으면 반영)
  const used = readJson(path.join(HERE, '창고_사용기록.json'), []);
  const u = (Array.isArray(used) ? used : []).find((x) => x.post === id);
  if (u) { u.ids = sc.scenes.map((s) => s.img); fs.writeFileSync(path.join(HERE, '창고_사용기록.json'), JSON.stringify(used, null, 1), 'utf8'); }
  const short = readJson(path.join(HERE, '창고_부족기록.json'), []);
  if (Array.isArray(short)) {
    const keep = short.filter((x) => x.post !== id || sc.scenes.some((s) => s.no === x.no && s.match === '대체' && x.used === `${s.img} ${s.img_name}`));
    if (keep.length !== short.length) fs.writeFileSync(path.join(HERE, '창고_부족기록.json'), JSON.stringify(keep, null, 1), 'utf8');
  }
  const tone = toneCheck(sc.scenes);

  const s2 = step(`${id} 목소리`, 'node', ['tts-make.js', '--scenes', path.join('jobs', id, 'scenes.json'), '--voice', VOICE, '--rate', RATE], { timeoutMs: 30 * 60 * 1000 });
  if (!s2.ok) await fail(`목소리 실패\n${lastLogLines('tts_', 8)}`);
  const ttsDir = path.join(HERE, `tts_${sc.post || id}_${VOICE}_r${RATE}_p`);
  fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
  const mp4 = path.join(HERE, 'out', `${id}.mp4`);
  const s3 = step(`${id} 영상 만들기`, 'python3', ['render_preview.py', path.join('jobs', id, 'scenes.json'), path.join('jobs', id, 'img'), mp4], { timeoutMs: 90 * 60 * 1000, env: { TTS: ttsDir, WIDE: '1', XF: '0.12' } });   // 장면 사이 겹침 0.12초 (12/22 비광도기님: 그림 두 개 겹쳐 보임)
  if (!s3.ok || !fs.existsSync(mp4)) await fail('영상 만들기 실패 (깃허브 실행 기록을 보십시오)');
  const sec = duration(mp4);
  const mb = Math.round((fs.statSync(mp4).size / 1048576) * 10) / 10;

  // 챕터(목차): 0:00 들어가며 + 부분마다 첫 장면 시작 시각
  const st = readJson(mp4.replace(/\.mp4$/, '_starts.json'), {});
  const starts = Array.isArray(st.starts) ? st.starts : [];
  const chap = [];
  if (starts.length === sc.scenes.length) {
    chap.push(`0:00 들어가며`);
    (sc.chapters || []).forEach((c) => {
      const k = sc.scenes.findIndex((s) => Number(s.part) === Number(c.part));
      if (k > 0) chap.push(`${clock(starts[k])} ${c.title}`);
    });
  }
  const chapFile = path.join(HERE, 'out', `${id}_챕터.txt`);
  fs.writeFileSync(chapFile, `${chap.join('\n')}\n`, 'utf8');

  const tag = `longform-${id}`;
  const relTitle = `묶음 긴 영상 ${id} — ${String(sc.title || '').slice(0, 60)}`;
  const video = await uploadAsset(tag, relTitle, mp4, `${id}_${RUN}.mp4`, 'video/mp4');
  const srt = mp4.replace(/\.mp4$/, '.srt');
  const srtUrl = fs.existsSync(srt) ? await uploadAsset(tag, relTitle, srt, `${id}_${RUN}.srt`, 'application/x-subrip') : '';
  const chapUrl = await uploadAsset(tag, relTitle, chapFile, `${id}_${RUN}_chapters.txt`, 'text/plain');

  const alt = sc.scenes.filter((s) => s.match === '대체').map((s) => `${s.no}번 장면: 원한 그림 "${s.want}" → 쓴 그림 ${s.img} ${s.img_name}`);
  const ok = Boolean(video);
  const subject = `묶음 영상 ${kstNow().slice(0, 10)} — ${ok ? '' : '실패(주소 없음) '}${sc.title || id} (${clock(sec)})`;
  const text = [
    `묶음 영상 2단계: 영상을 만들었습니다(유튜브에는 아직 안 올림).`,
    `묶음 ${id} · 장면 ${sc.scenes.length}개 · 길이 ${clock(sec)} · ${mb}MB · 목소리 ${s2.sec}초 + 영상 ${s3.sec}초`,
    '',
    `영상: ${video || '(올리기 실패)'}`,
    `자막 파일: ${srtUrl || '(없음)'}`,
    `챕터 파일: ${chapUrl || '(없음)'}`,
    '',
    '챕터(유튜브 설명에 넣을 목차):',
    chap.length ? chap.join('\n') : '(장면 시각을 못 읽음)',
    '',
    `그림 분위기 검사: ${tone || '통과'}`,
    alt.length ? `대체 그림 ${alt.length}장:\n${alt.join('\n')}` : '대체 그림 없음',
  ].join('\n');
  console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
  if (!NO_MAIL) {
    try { await gas({ action: 'longform_result', subject, text }, 60 * 1000); log('결과 메일 보냄'); } catch (e) { log(`결과 메일 실패: ${e.message}`); }
  }
  log(`=== 묶음 영상 끝 — ${ok ? '성공' : '실패'} ===`);
  process.exit(ok ? 0 : 1);
}

// 글 고르기(pick, 12/22): GAS 글 목록에서 같은 주제 3~4편을 bundle-pick.js로 고름. 지금은 시험 — 결과를 메일로만 보내고 대본은 만들지 않음
async function bundlePick() {
  log(`=== 묶음 글 고르기(시험) · ${kstNow()} KST ===`);
  const finish = async (ok, subject, text) => {
    console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
    if (!NO_MAIL) { try { await gas({ action: 'longform_result', subject, text }, 60 * 1000); log('결과 메일 보냄'); } catch (e) { log(`결과 메일 실패: ${e.message}`); } }
    log(`=== 묶음 글 고르기 끝 — ${ok ? '성공' : '실패'} ===`);
    process.exit(ok ? 0 : 1);
  };
  let jobs = [];
  try {
    const data = await gas({ action: 'longform_jobs', with_body: true }, GAS_TIMEOUT_MS);
    jobs = Array.isArray(data.jobs) ? data.jobs : [];
  } catch (e) {
    await finish(false, `묶음 글 고르기 ${kstNow().slice(0, 10)} — 실패(글 목록 못 받음)`, e.message);
  }
  fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
  const jobsFile = path.join(HERE, 'out', '_pick_jobs.json');   // 본문이 들어 있어 저장소에는 저장하지 않음
  const outFile = path.join(HERE, 'out', '_pick.json');
  fs.writeFileSync(jobsFile, JSON.stringify(jobs.map((j) => ({ postId: j.postId, blogTitle: j.blogTitle, blogLink: j.blogLink || '', body: j.body })), null, 1), 'utf8');
  const r = step('묶음 글 고르기', 'node', ['bundle-pick.js', '--jobs-file', jobsFile, '--out', outFile], { timeoutMs: 20 * 60 * 1000 });
  const p = readJson(outFile, null);
  if (!r.ok || !p) await finish(false, `묶음 글 고르기 ${kstNow().slice(0, 10)} — 실패`, `bundle-pick 실패 (${r.sec}초)\n${lastLogLines('pick_', 20)}`);
  if (!p.found) {
    await finish(true, `묶음 글 고르기 ${kstNow().slice(0, 10)} — 이번 회차 묶음 없음(시험)`, [`글 목록 ${jobs.length}편 · 이미 묶음에 쓴 글 ${(p.used || []).length}편`, ...(p.notes || []), '', '실제 운행이면 이번 회차는 건너뜁니다.', '', lastLogLines('pick_', 12)].join('\n'));
  }
  const L = [
    `묶음 글 고르기 시험: 대본은 만들지 않았습니다.`,
    `범위 최근 ${p.window}일 · ${p.level} · 후보 ${p.candidates}편 · 이미 묶음에 쓴 글 ${(p.used || []).length}편 제외`,
    '',
    `주제: ${p.theme}`,
    ...p.posts.map((x, i) => `${i + 1}. ${x} ${p.titles[i] || ''}`),
    '',
    `고른 까닭: ${p.why}`,
  ];
  if (p.passed && Object.keys(p.passed).length) L.push('', '본문에 이미 지난 기한이 보이는 글(대본에서 빼야 함):', ...Object.entries(p.passed).map(([k, v]) => `- ${k}: ${v.join(', ')}`));
  if (p.skipped && p.skipped.length) L.push('', '뺀 글:', ...p.skipped.map((s) => `- ${s.id}: ${s.why}`));
  L.push('', `이대로 대본을 만들려면: bundle 칸에 ${p.posts.join(',')} · bundle_stage 칸에 script`);
  await finish(true, `묶음 글 고르기 ${kstNow().slice(0, 10)} — ${p.level} · ${p.theme} (${p.posts.length}편, 시험)`, L.join('\n'));
}

// 3단계(upload, 12/22): 릴리스에 있는 가장 최근 묶음 영상·자막·챕터를 받아 유튜브에 올림(기본 비공개). yt 칸에 dry를 넣으면 열쇠·설명만 확인하고 올리지 않음
async function fetchTo(url, file) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(5 * 60 * 1000) });
  if (!res.ok) throw new Error(`[${res.status}] ${url}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}
function bundleDesc(sc, chap) {
  const L = [sc.title, ''];
  const parts = (sc.chapters || []).map((c) => c.title);
  if (parts.length) L.push(`같은 주제 블로그 글 ${(sc.posts || []).length}편을 한 영상으로 정리했습니다.`, `이 영상에서 볼 것: ${parts.join(' · ')}`, '');
  if (chap.trim()) L.push('목차', chap.trim(), '');
  if ((sc.posts || []).length) {
    L.push('바탕이 된 블로그 글');
    sc.posts.forEach((p, i) => {
      L.push(`${i + 1}. ${p.blogTitle}`);
      if (p.blogLink) L.push(String(p.blogLink).split('?')[0]);
    });
    L.push('');
  }
  if (sc.source) L.push(sc.source);
  L.push('영상 속 금액 예시는 이해를 돕기 위한 가정이며, 실제 보험료는 국민건강보험공단에서 확인하세요.');
  L.push('영상 속 그림과 목소리는 AI로 만들었습니다.');
  return `${L.join('\n')}\n`;
}
async function bundleUpload() {
  const id = BUNDLE_ID;
  const privacy = ['public', 'private', 'unlisted'].includes(String(process.env.BUNDLE_PRIVACY || '').trim()) ? String(process.env.BUNDLE_PRIVACY).trim() : 'private';
  log(`=== 묶음 영상 3단계(유튜브) · ${kstNow()} KST · ${id || '(묶음 이름 없음)'} · 유튜브 ${YT_MODE} · ${privacy} ===`);
  const finish = async (ok, subject, text) => {
    console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
    if (!NO_MAIL) { try { await gas({ action: 'longform_result', subject, text }, 60 * 1000); log('결과 메일 보냄'); } catch (e) { log(`결과 메일 실패: ${e.message}`); } }
    log(`=== 묶음 유튜브 끝 — ${ok ? '성공' : '실패'} ===`);
    process.exit(ok ? 0 : 1);
  };
  const bad = (why) => finish(false, `묶음 유튜브 ${kstNow().slice(0, 10)} — 실패 ${id}`, why);
  if (!id) await bad('묶음 이름(bundle_YYYYMMDD_k)을 bundle 칸에 넣어야 합니다');
  const scFile = path.join(HERE, 'jobs', id, 'scenes.json');
  const sc = readJson(scFile, null);
  if (!sc || !sc.bundle) await bad(`묶음 장면표가 없음: jobs/${id}/scenes.json`);
  if (sc.youtube) await bad(`이미 올린 묶음 — ${sc.youtube}`);
  if (!YT_ON) await bad('유튜브 스위치가 꺼져 있음(yt 칸이 1 또는 dry여야 함)');
  const repo = process.env.GH_REPOSITORY;
  const api = `${process.env.GH_API || 'https://api.github.com'}/repos/${repo}`;
  const rel = await gh('GET', `${api}/releases/tags/longform-${id}`);
  const assets = rel.data && Array.isArray(rel.data.assets) ? rel.data.assets : [];
  const mp4a = assets.filter((a) => /\.mp4$/.test(a.name)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  if (rel.status >= 300 || !mp4a) await bad(`릴리스에 영상이 없음 [${rel.status}]`);
  const stem = mp4a.name.replace(/\.mp4$/, '');
  const srta = assets.find((a) => a.name === `${stem}.srt`);
  const chapa = assets.find((a) => a.name === `${stem}_chapters.txt`);
  fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
  const mp4 = path.join(HERE, 'out', `${id}.mp4`);
  const srt = path.join(HERE, 'out', `${id}.srt`);
  let chap = '';
  try {
    await fetchTo(mp4a.browser_download_url, mp4);
    if (srta) await fetchTo(srta.browser_download_url, srt);
    if (chapa) { const cf = path.join(HERE, 'out', `${id}_챕터.txt`); await fetchTo(chapa.browser_download_url, cf); chap = fs.readFileSync(cf, 'utf8'); }
  } catch (e) {
    await bad(`내려받기 실패 ${e.message}`);
  }
  log(`내려받음 ${mp4a.name} · ${duration(mp4)}초 · 자막 ${srta ? '있음' : '없음'} · 챕터 ${chapa ? '있음' : '없음'}`);
  const descFile = path.join(HERE, 'jobs', id, 'yt_desc.txt');
  const desc = bundleDesc(sc, chap);
  fs.writeFileSync(descFile, desc, 'utf8');
  const title = String(sc.title || '').trim();
  const args = ['yt_upload.py', '--file', mp4, '--title', title, '--desc-file', descFile, '--privacy', privacy];
  if (srta) args.push('--srt', srt);
  if (YT_MODE === 'dry') args.push('--dry-run');
  log(`▶ ${id} 유튜브${YT_MODE === 'dry' ? ' 시험(올리지 않음)' : ' 올리기'}`);
  const r = spawnSync('python3', args, { cwd: HERE, encoding: 'utf8', timeout: 30 * 60 * 1000 });
  const outText = String(r.stdout || '');
  process.stdout.write(outText);
  if (r.stderr) process.stdout.write(String(r.stderr).split('\n').slice(-5).join('\n') + '\n');
  let res = null;
  try { res = JSON.parse(outText.trim().split('\n').pop()); } catch (e) { /* 아래 */ }
  const head = [`영상 파일: ${mp4a.name} (${duration(mp4)}초)`, `자막 파일: ${srta ? srta.name : '없음'}`, `공개 범위: ${privacy}`, `제목: ${title}`, '', '----- 설명란 -----', desc.trim(), '------------------'];
  if (!res || !res.ok) await bad([`유튜브 ${YT_MODE === 'dry' ? '시험' : '올리기'} 실패: ${res ? res.error : `결과를 못 읽음 (끝 코드 ${r.status})`}`, '', ...head].join('\n'));
  if (res.dry) await finish(true, `묶음 유튜브 ${kstNow().slice(0, 10)} — 시험 통과(올리지 않음) ${title}`, ['유튜브 시험 통과 — 열쇠 확인, 올리지 않음.', '', ...head].join('\n'));
  sc.youtube = res.url;
  sc.ytUploaded = RUN;
  sc.ytPrivacy = privacy;
  sc.ytCaption = res.caption || '';
  fs.writeFileSync(scFile, `${JSON.stringify(sc, null, 2)}\n`, 'utf8');
  await finish(true, `묶음 유튜브 ${kstNow().slice(0, 10)} — 올림(${privacy}) ${title}`, [`유튜브 올림: ${res.url}`, `자막: ${res.caption || ''}`, '', ...head].join('\n'));
}

function mailText(results, skipped, info) {
  const L = [];
  const mode = YT_MODE === '1' ? '유튜브 자동 업로드 켬' : YT_MODE === 'dry' ? '유튜브 시험(열쇠만 확인, 올리지 않음)' : '그림자 운행(유튜브에 올리지 않음)';
  L.push(`긴 영상 서버 실행 ${kstNow()} KST — ${mode}`);
  L.push(`목록 ${info.total}편 · 시작일(${START_ID}) 앞 ${info.old}편 건너뜀 · 이미 만든 글 ${info.done}편 · 본문 안 온 글 ${info.noBody}편`);
  L.push('');
  if (!results.length) L.push('오늘 새로 만든 글은 없습니다.');
  results.forEach((r, i) => {
    L.push(`■ ${i + 1}. ${r.postId} · ${r.status}`);
    L.push(`  블로그 제목: ${r.blogTitle}`);
    if (r.title) L.push(`  영상 제목: ${r.title}`);
    if (r.video) L.push(`  영상: ${r.video}`);
    if (r.youtube) L.push(`  유튜브: ${r.youtube}`);
    if (r.ytNote && YT_ON) L.push(`  유튜브 참고: ${r.ytNote}`);
    if (r.sec) L.push(`  길이 ${Math.floor(r.sec / 60)}분 ${r.sec % 60}초 · ${r.mb}MB · 만드는 데 ${r.minutes}분 · 장면표 ${r.tries}번째에 통과`);
    if (r.match) L.push(`  그림 맞는 정도: 딱맞음 ${r.match.딱맞음} · 비슷함 ${r.match.비슷함} · 대체 ${r.match.대체}`);
    (r.alt || []).forEach((a) => L.push(`  ※ 대체 — ${a}`));
    if (r.reason) L.push(`  실패 이유: ${r.reason}`);
    if (r.note) L.push(`  참고: ${r.note}`);
    L.push('');
  });
  if (skipped.length) {
    L.push('다음에 다시 시도:');
    skipped.forEach((s) => L.push(`  ${s}`));
  }
  return L.join('\n');
}

(async () => {
  if (BUNDLE_POSTS.length || BUNDLE_ID || BUNDLE_STAGE === 'pick') { await bundleRun(); return; }   // 12/22 묶음 영상
  if (UPLOAD_IDS.length) { await uploadOnly(); return; }
  log(`=== run_daily · ${kstNow()} KST · 시작일 ${START_ID} · 한 번에 ${MAX_POSTS}편까지${ONLY ? ` · 이 글만 ${ONLY}` : ''} ===`);
  let jobs;
  try {
    const started = Date.now();
    const data = await gas({ action: 'longform_jobs', with_body: true }, GAS_TIMEOUT_MS);
    jobs = Array.isArray(data.jobs) ? data.jobs : [];
    log(`GAS 목록 ${jobs.length}편 · ${Math.round((Date.now() - started) / 1000)}초`);
  } catch (e) {
    log(`=== 결과: 실패 — 글 목록을 못 받음: ${e.message} ===`);
    process.exit(2);
  }
  const done = readJson(DONE_FILE, {});
  const info = { total: jobs.length, old: 0, done: 0, noBody: 0 };
  const todo = [];
  const skipped = [];
  jobs.slice().sort((a, b) => String(a.postId).localeCompare(String(b.postId))).forEach((j) => {
    const id = String(j.postId || '');
    if (!/^\d{8}_r\d+$/.test(id)) return;
    if (ONLY && id !== ONLY) return;
    if (!ONLY && id.slice(0, 8) < START_ID) { info.old += 1; return; }
    const d = done[id];
    if (d && (d.status !== '실패' || (d.fails || 0) >= MAX_FAILS) && !ONLY) { info.done += 1; return; }
    if (typeof j.body !== 'string' || j.body.length < 300) { info.noBody += 1; skipped.push(`${id} — 드라이브 본문이 아직 없음`); return; }
    todo.push(j);
  });
  const now = todo.slice(0, MAX_POSTS);
  todo.slice(MAX_POSTS).forEach((j) => skipped.push(`${j.postId} — 한 번에 ${MAX_POSTS}편까지라 다음 실행으로`));
  log(`만들 글 ${now.length}편: ${now.map((j) => j.postId).join(', ') || '없음'}`);

  const results = [];
  for (const j of now) {
    // eslint-disable-next-line no-await-in-loop
    const prev = done[j.postId] || {};
    let r;
    try {
      r = await makeOne(j, prev);
    } catch (e) {
      // 예상 못 한 오류가 나도 다음 글·결과 메일·기록은 계속 (11/6)
      log(`✘ ${j.postId} 예상 못 한 오류: ${e.message}`);
      r = { postId: j.postId, row: j.row, blogTitle: j.blogTitle, blogLink: j.blogLink || '', made: RUN, status: '실패', reason: `예상 못 한 오류: ${e.message}${e.cause && e.cause.code ? ` (${e.cause.code})` : ''}` };
    }
    results.push(r);
    done[j.postId] = { ...r, fails: r.status === '실패' ? (prev.fails || 0) + 1 : 0 };
    delete done[j.postId].reason;
    delete done[j.postId].ytNew;
    if (prev.youtube && !done[j.postId].youtube) done[j.postId].youtube = prev.youtube;   // 다시 만들다 실패해도 올린 기록은 지키기
    if (r.status === '실패') done[j.postId].lastReason = String(r.reason || '').split('\n')[0];
    fs.writeFileSync(DONE_FILE, JSON.stringify(done, null, 1), 'utf8');
    log(`— ${j.postId}: ${r.status}${r.video ? ` · ${r.video}` : ''}`);
  }

  const nOk = results.filter((r) => r.status !== '실패').length;
  const nFail = results.length - nOk;
  const nAlt = results.reduce((a, r) => a + ((r.match && r.match.대체) || 0), 0);
  const nYt = results.filter((r) => r.ytNew).length;
  const subject = `결과 ${kstNow().slice(0, 10)} — 만듦 ${nOk}편 · 실패 ${nFail}편${nAlt ? ` · 대체 그림 ${nAlt}장` : ''}${YT_MODE === '1' ? ` · 유튜브 ${nYt}편` : ''}`;
  const text = mailText(results, skipped, info);
  console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
  const quietBackup = RUN_EVENT === 'schedule' && results.length === 0;   // 예비 예약이 할 일 없이 돌면 메일을 보내지 않음(본 실행이 이미 보냄)
  if (quietBackup) log('예비 예약 실행 — 새로 만든 글이 없어 메일은 보내지 않음');
  if (!NO_MAIL && !quietBackup) {
    try {
      const m = await gas({ action: 'longform_result', subject, text }, 60 * 1000);
      log(`결과 메일 보냄 (${JSON.stringify(m.mail === undefined ? '' : m.mail).slice(0, 60)})`);
    } catch (e) {
      log(`결과 메일 실패: ${e.message}`);
    }
  }
  log(`=== 결과: ${nFail ? '일부 실패' : '성공'} — 만듦 ${nOk} · 실패 ${nFail} ===`);
  process.exit(nFail ? 1 : 0);
})();
