// bundle-auto.js — 묶음 영상 자동 운행 (쇼츠창 2026-12-22, 비광도기님 승인)
//
// 매일 한 번(bundle.yml 예약) 돌며 할 일만 함:
//   1) 공개: 비공개로 올린 지 24시간이 지난 묶음 영상을 공개로 바꿈(B 방식). 막아 둔 것·비축분은 그대로.
//            공개 전에 대본에 이미 지난 기한이 있는지 다시 보고, 있으면 공개하지 않고 메일
//   2) 다시: 어제까지 실패한 회차를 원인별로 1번만 다시 (대본 실패 → 다른 글 조합 · 영상/발음검사/올리기 실패 → 같은 묶음)
//   3) 만들기: 만드는 날(수·토)에 글 고르기 → 대본 → 영상 → 발음 검사 → 비공개 올리기
//   4) 일요일: 이번 주 공개 0편이면 비축분 공개 · 비축분이 없으면 1편 만들어 둠 · 주간 집계 메일
// 각 단계는 run_daily.js 묶음 모드(pick·script·video·upload)와 voice_check.py를 그대로 부름(메일은 이 파일이 한 통으로 모아 보냄)
// 상태: longform/bundle_state.json (워크플로가 저장소에 저장)
// 손 실행 입력(환경 변수): AUTO_RESUME=묶음 이름(영상부터 이어 하기) · AUTO_RETRY_NOW=1(오늘 실패한 것도 바로 다시 — 손 실행 때 켜짐) · AUTO_MAKE=1(오늘 만들기) · AUTO_POSTS=글번호들(고르기 건너뜀) · AUTO_HOLD=묶음 이름(공개 막기) · AUTO_RELEASE=묶음 이름(막기 풀기) · AUTO_NOW(시험용 KST 시각 YYYYMMDDHHmm)

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { passedDeadlines } = require('./bundle-pick.js');

const HERE = __dirname;
const STATE_FILE = path.join(HERE, 'bundle_state.json');
const MAKE_DAYS = [3, 6];            // 수·토 (일=0)
const PUBLIC_AFTER_H = 24;           // B 방식: 비공개로 올린 뒤 24시간 안에 막지 않으면 공개
const NO_MAIL = process.argv.includes('--no-mail');

// ── 시각 (KST) ───────────────────────────────────────
function nowKst() {
  const m = String(process.env.AUTO_NOW || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]));
  return new Date();
}
const NOW = nowKst();
const K = new Date(NOW.getTime() + 9 * 3600000);
// 깃허브 예약은 몇 시간씩 늦게 돌 수 있음(12/23 20:17 예약이 12/24 02:55에 돎) — 새벽 06시 전에 돈 실행은 전날 실행으로 봄
const LATE_RUN = K.getUTCHours() < 6;
const KD = new Date(K.getTime() - (LATE_RUN ? 86400000 : 0));
const TODAY = KD.toISOString().slice(0, 10).replace(/-/g, '');
const DOW = KD.getUTCDay();
const KST_STR = `${K.toISOString().slice(0, 10)} ${K.toISOString().slice(11, 16)}`;
function weekStart(ymd) {   // 월요일
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)));
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
}
const WEEK = weekStart(TODAY);
const kstOf = (iso) => { const d = new Date(new Date(iso).getTime() + 9 * 3600000); return d.toISOString().slice(0, 10).replace(/-/g, ''); };

const LINES = [];
function log(...a) {
  const line = `[${new Date(Date.now() + 9 * 3600000).toISOString().slice(11, 19)}] ${a.join(' ')}`;
  console.log(line);
}
function note(s) { LINES.push(s); log(s); }
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return d; } }

const state = readJson(STATE_FILE, null) || { bundles: {}, attempts: [], lastWeekly: '' };
state.bundles = state.bundles || {};
state.attempts = state.attempts || [];
function save() { fs.writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 1)}\n`, 'utf8'); }

// ── 단계 실행 ────────────────────────────────────────
function runStage(stage, env, timeoutMin) {
  const started = Date.now();
  log(`▶ ${stage}`);
  const r = spawnSync('node', ['run_daily.js', '--no-mail'], {
    cwd: HERE, encoding: 'utf8', timeout: timeoutMin * 60 * 1000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, BUNDLE_STAGE: stage, ...env },
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  process.stdout.write(out.split('\n').slice(-40).join('\n') + '\n');
  const sec = Math.round((Date.now() - started) / 1000);
  log(`${r.status === 0 ? '✓' : '✘'} ${stage} — ${sec}초 (끝 코드 ${r.status})`);
  const mail = (out.match(/----- 메일 -----\n([\s\S]*?)\n----------------/) || [])[1] || '';
  return { ok: r.status === 0, out, sec, mail };
}
function voiceCheck(id) {
  const mp4 = path.join(HERE, 'out', `${id}.mp4`);
  const outFile = path.join(HERE, 'out', `${id}_voice.json`);
  if (!fs.existsSync(mp4)) return { run: false, why: '영상 파일이 이 실행에 없음' };
  log(`▶ 발음 검사 ${id}`);
  const r = spawnSync('python3', ['voice_check.py', '--mp4', mp4, '--scenes', path.join('jobs', id, 'scenes.json'), '--out', outFile, '--model', 'medium'], { cwd: HERE, encoding: 'utf8', timeout: 40 * 60 * 1000 });
  process.stdout.write(String(r.stdout || '').slice(-600));
  const res = readJson(outFile, null);
  if (!res || r.status === 2 || res.error) return { run: false, why: `발음 검사 실행 실패 ${(res && res.error) || r.status}` };
  return { run: true, ok: res.ok, ratio: res.ratio, min: res.min_ratio, worst: (res.worst || []).slice(0, 3) };
}
function setPrivacy(videoId, privacy) {
  const r = spawnSync('python3', ['yt_upload.py', '--title', 'privacy', '--video-id', videoId, '--set-privacy', privacy], { cwd: HERE, encoding: 'utf8', timeout: 5 * 60 * 1000 });
  let res = null;
  try { res = JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch (e) { /* 아래 */ }
  return res || { ok: false, error: `결과를 못 읽음 (끝 코드 ${r.status}) ${String(r.stderr || '').slice(-200)}` };
}
function staleIn(id) {
  const sc = readJson(path.join(HERE, 'jobs', id, 'scenes.json'), null);
  if (!sc) return ['장면표 없음'];
  const text = sc.scenes.map((s) => s.narration).join(' ');
  return passedDeadlines(text, `${TODAY}_r0`, TODAY);
}

// ── 한 편 만들기 (단계 이어서) ─────────────────────────
// from: 'pick' | 'video' | 'upload' — 실패한 회차를 이어 할 때 그 단계부터
async function make({ reserve = false, posts = null, from = 'pick', id = null, exclude = [], kind = 'make' }) {
  const rec = { date: TODAY, kind, reserve };
  state.attempts.push(rec);
  const tag = reserve ? '비축분' : '이번 회차';
  const later = (s) => (kind === 'retry' ? '' : ` — ${s}`);   // 다시 하기 중 실패면 "내일 다시"라고 쓰지 않음
  // 1) 글 고르기
  if (from === 'pick' && !posts) {
    const p = runStage('pick', { PICK_EXCLUDE: exclude.join(',') }, 25);
    const pick = readJson(path.join(HERE, 'out', '_pick.json'), null);
    if (!p.ok || !pick) { rec.result = 'failed'; rec.stage = 'pick'; note(`✘ ${tag} 글 고르기 실패${later('내일 1번 다시')}`); return fail(null, 'pick', '글 고르기 실패', [], reserve, rec); }
    if (!pick.found) { rec.result = 'no-material'; note(`— ${tag}: 묶을 재료가 없음 (4주·8주 모두) — 이번 회차 건너뜀. ${(pick.notes || []).join(' / ')}`); return null; }
    posts = pick.posts;
    rec.theme = pick.theme;
    note(`· ${tag} 글 고르기: ${pick.level} · ${pick.theme} · ${posts.join(', ')} (최근 ${pick.window}일)`);
  }
  // 2) 대본
  if (from === 'pick') {
    const s = runStage('script', { BUNDLE_POSTS: posts.join(',') }, 45);
    const m = s.out.match(/▶ (bundle_\d{8}_\d+) 묶음 장면표/);
    id = m ? m[1] : null;
    if (!s.ok || !id || !fs.existsSync(path.join(HERE, 'jobs', id, 'scenes.json'))) {
      rec.result = 'failed'; rec.stage = 'script';
      note(`✘ ${tag} 대본 실패 ${id || ''}${later('내일 다른 글 조합으로 1번 다시')}`);
      return fail(id, 'script', '대본 검사 통과 못 함', posts, reserve, rec);
    }
    const sc = readJson(path.join(HERE, 'jobs', id, 'scenes.json'), {});
    state.bundles[id] = { posts, theme: rec.theme || '', title: sc.title || '', made: TODAY, reserve, status: 'script', retries: 0 };
    note(`· 대본 ${id}: ${sc.title} (장면 ${sc.scenes.length}개)`);
  }
  rec.id = id;
  const b = state.bundles[id];
  // 3) 영상 + 4) 발음 검사
  if (from === 'pick' || from === 'video') {
    const v = runStage('video', { BUNDLE_POSTS: id }, 100);
    if (!v.ok) { rec.result = 'failed'; rec.stage = 'video'; note(`✘ ${id} 영상 실패${later('내일 같은 대본으로 1번 다시')}`); return fail(id, 'video', '영상 만들기 실패', posts, reserve, rec); }
    const dur = (v.mail.match(/길이 (\d+:\d{2})/) || [])[1] || '';
    b.length = dur;
    const vc = voiceCheck(id);
    if (!vc.run) { rec.result = 'failed'; rec.stage = 'video'; note(`✘ ${id} ${vc.why}${later('내일 1번 다시')}`); return fail(id, 'video', vc.why, posts, reserve, rec); }
    b.voice = { ratio: vc.ratio, min: vc.min };
    if (!vc.ok) {
      b.status = 'voice-hold'; rec.result = 'voice-hold';
      note(`✘ ${id} 발음 검사 미달 — 전체 ${Math.round(vc.ratio * 100)}% · 가장 낮은 장면 ${Math.round(vc.min * 100)}% → 올리지 않음(확인 필요)`);
      vc.worst.forEach((w) => note(`   ${w.no}번 장면 ${Math.round(w.ratio * 100)}%: ${String(w.script).slice(0, 60)}`));
      return id;
    }
    note(`· 영상 ${id} ${dur} · 발음 검사 통과 (전체 ${Math.round(vc.ratio * 100)}% · 가장 낮은 장면 ${Math.round(vc.min * 100)}%)`);
  }
  // 5) 비공개 올리기
  const u = runStage('upload', { BUNDLE_POSTS: id, BUNDLE_PRIVACY: 'private', YT_UPLOAD: '1' }, 30);
  const sc2 = readJson(path.join(HERE, 'jobs', id, 'scenes.json'), {});
  if (!u.ok || !sc2.youtube) { rec.result = 'failed'; rec.stage = 'upload'; note(`✘ ${id} 유튜브 올리기 실패${later('내일 올리기만 1번 다시')}`); return fail(id, 'upload', (u.mail.split('\n')[1] || '올리기 실패').slice(0, 200), posts, reserve, rec); }
  b.status = 'private';
  b.youtube = sc2.youtube;
  b.videoId = String(sc2.youtube).split('/').pop();
  b.uploadedAt = NOW.toISOString();
  rec.result = 'uploaded';
  note(reserve
    ? `✔ 비축분 비공개로 올림: ${sc2.youtube} — 공개 0편인 주의 일요일에 공개(그 전에 기한 검사)`
    : `✔ 비공개로 올림: ${sc2.youtube} — ${PUBLIC_AFTER_H}시간 뒤 다음 실행에서 자동 공개 (막으려면 bundle.yml을 hold 칸에 ${id} 넣고 실행)`);
  return id;
}
function fail(id, stage, reason, posts, reserve, rec) {
  const key = id || `fail_${TODAY}_${state.attempts.length}`;
  const prev = state.bundles[key] || {};
  state.bundles[key] = { ...prev, posts: posts || prev.posts || [], made: prev.made || TODAY, reserve, status: 'failed', stage, reason, failedOn: TODAY, retries: prev.retries || 0 };
  rec.id = key;
  return null;
}

// ── 할 일 ──────────────────────────────────────────
function holdRelease() {
  const h = String(process.env.AUTO_HOLD || '').trim();
  const r = String(process.env.AUTO_RELEASE || '').trim();
  if (h && state.bundles[h]) { state.bundles[h].hold = true; note(`· ${h} 공개 막음 (자동 공개 안 함)`); }
  if (r && state.bundles[r]) { delete state.bundles[r].hold; note(`· ${r} 막기 풀음 (다음 실행부터 자동 공개 대상)`); }
}
function publishDue() {
  Object.entries(state.bundles).forEach(([id, b]) => {
    if (b.status !== 'private' || b.reserve || b.hold || !b.videoId || !b.uploadedAt) return;
    if (NOW - new Date(b.uploadedAt) < PUBLIC_AFTER_H * 3600000) return;
    publishOne(id, b);
  });
}
function publishOne(id, b) {
  const stale = staleIn(id);
  if (stale.length) { b.status = 'stale'; note(`✘ ${id} 공개 안 함 — 대본에 이미 지난 기한 ${stale.join(', ')} (비공개 그대로)`); return false; }
  const r = setPrivacy(b.videoId, 'public');
  if (!r.ok) { note(`✘ ${id} 공개 바꾸기 실패: ${r.error} — 다음 실행에서 다시`); return false; }
  b.status = 'public';
  b.publicAt = NOW.toISOString();
  note(`✔ 공개함: ${b.youtube} (${b.title || id})`);
  return true;
}
async function retryDue() {
  for (const [id, b] of Object.entries(state.bundles)) {
    if (b.status !== 'failed' || (b.retries || 0) >= 1 || !b.failedOn || (b.failedOn >= TODAY && process.env.AUTO_RETRY_NOW !== '1')) continue;
    b.retries = (b.retries || 0) + 1;
    note(`· 다시 하기: ${id} (${b.stage} 단계에서 실패: ${b.reason || ''})`);
    let res;
    if (b.stage === 'pick' || b.stage === 'script') {
      b.status = 'given_up';   // 이 회차 기록은 닫고, 다른 글 조합으로 새 회차를 만듦
      // eslint-disable-next-line no-await-in-loop
      res = await make({ reserve: b.reserve, exclude: b.posts || [], kind: 'retry' });
    } else {
      // eslint-disable-next-line no-await-in-loop
      res = await make({ reserve: b.reserve, from: b.stage === 'upload' ? 'upload' : 'video', id, posts: b.posts, kind: 'retry' });
    }
    const after = state.bundles[res || id] || b;
    if (!res && after.status === 'failed') { after.status = 'given_up'; note(`✘ ${id} 두 번째도 실패 — 이번 회차 포기`); }
  }
}
function weekPublished() {
  return Object.values(state.bundles).filter((b) => b.status === 'public' && b.publicAt && weekStart(kstOf(b.publicAt)) === WEEK);
}
async function sunday() {
  if (DOW !== 0 || state.lastWeekly === TODAY) return;
  let pub = weekPublished();
  const reserveEntry = Object.entries(state.bundles).find(([, b]) => b.reserve && b.status === 'private' && b.videoId);
  if (!pub.length && reserveEntry) {
    note(`· 이번 주 공개 0편 — 비축분 ${reserveEntry[0]} 공개 시도`);
    if (publishOne(reserveEntry[0], reserveEntry[1])) reserveEntry[1].reserve = false;
  }
  if (!Object.values(state.bundles).some((b) => b.reserve && b.status === 'private')) {
    note('· 비축분이 없어 1편 만들어 둠');
    await make({ reserve: true, kind: 'reserve' });
  }
  pub = weekPublished();
  const wk = state.attempts.filter((a) => weekStart(a.date) === WEEK);
  const fails = wk.filter((a) => a.result === 'failed' || a.result === 'voice-hold');
  const prevWeekZero = state.weekly && state.weekly.length && state.weekly[state.weekly.length - 1].published === 0;
  state.weekly = [...(state.weekly || []), { week: WEEK, published: pub.length, attempts: wk.length }].slice(-12);
  state.lastWeekly = TODAY;
  WEEKLY.push(
    `주간 집계 (${WEEK.slice(4, 6)}/${WEEK.slice(6)} 주): 목표 2편 / 공개 ${pub.length}편 / 시도 ${wk.length}번 / 실패·보류 ${fails.length}번`,
    ...pub.map((b) => `- 공개: ${b.title || ''} ${b.youtube}`),
    ...fails.map((a) => `- ${a.result === 'voice-hold' ? '발음 보류' : '실패'}: ${a.id || ''} (${a.stage || ''})`),
    `비축분: ${Object.entries(state.bundles).filter(([, b]) => b.reserve && b.status === 'private').map(([k]) => k).join(', ') || '없음'}`,
  );
  if (pub.length === 0 && prevWeekZero) WEEKLY.unshift('⚠ 2주 연속 공개 0편입니다');
}
const WEEKLY = [];

async function gasMail(subject, text) {
  const url = process.env.CALLBACK_URL;
  const secret = process.env.CALLBACK_SECRET;
  if (!url || !secret || NO_MAIL) { console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`); return; }
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret, action: 'longform_result', subject, text }), redirect: 'follow', signal: AbortSignal.timeout(60000) });
    log(`결과 메일 [${res.status}]`);
  } catch (e) { log(`결과 메일 실패: ${e.message}`); }
  console.log(`\n----- 메일 -----\n${subject}\n${text}\n----------------`);
}

(async () => {
  log(`=== 묶음 자동 운행 · ${KST_STR} KST · 요일 ${'일월화수목금토'[DOW]}${LATE_RUN ? ' (새벽 실행 — 전날로 봄)' : ''} ===`);
  holdRelease();
  publishDue();
  // 손으로 이어 하기: AUTO_RESUME=묶음 이름 — 대본이 있는 묶음을 영상부터(이미 영상이 올라가 있으면 올리기부터) 다시
  const resume = String(process.env.AUTO_RESUME || '').trim();
  if (resume && state.bundles[resume] && fs.existsSync(path.join(HERE, 'jobs', resume, 'scenes.json'))) {
    const rb = state.bundles[resume];
    note(`· 이어 하기(손): ${resume} (전 상태 ${rb.status}${rb.stage ? ` · ${rb.stage}` : ''})`);
    await make({ reserve: rb.reserve, from: rb.stage === 'upload' ? 'upload' : 'video', id: resume, posts: rb.posts, kind: 'resume' });
  }
  await retryDue();
  const forced = String(process.env.AUTO_MAKE || '') === '1' || String(process.env.AUTO_POSTS || '').trim();
  const madeToday = state.attempts.some((a) => a.date === TODAY && a.kind === 'make');
  // 주 1~2편 (12/22 비광도기님): 이번 주(월~일)에 이미 2편 올렸으면 만드는 날이어도 쉼 — 비축분은 세지 않음
  const weekUp = Object.values(state.bundles).filter((b) => !b.reserve && b.uploadedAt && weekStart(kstOf(b.uploadedAt)) === WEEK).length;
  if (MAKE_DAYS.includes(DOW) && !madeToday && !forced && weekUp >= 2) note(`· 이번 주 이미 ${weekUp}편 올림 — 오늘은 만들지 않음`);
  else if ((MAKE_DAYS.includes(DOW) && !madeToday) || forced) {
    const posts = String(process.env.AUTO_POSTS || '').split(/[\s,]+/).filter((x) => /^\d{8}_r\d+$/.test(x));
    await make({ posts: posts.length >= 2 ? posts : null });
  }
  await sunday();
  save();
  if (!LINES.length && !WEEKLY.length) { log('할 일 없음 — 메일 안 보냄'); return; }
  const head = LINES.find((l) => /^✔|^✘/.test(l)) || LINES[0] || WEEKLY[0];
  const subject = `묶음 자동 ${TODAY.slice(4, 6)}/${TODAY.slice(6)} — ${String(head).replace(/^[✔✘·—]\s*/, '').slice(0, 70)}`;
  await gasMail(subject, [`묶음 영상 자동 운행 ${KST_STR} KST`, '', ...LINES, ...(WEEKLY.length ? ['', ...WEEKLY] : [])].join('\n'));
  const bad = state.attempts.some((a) => a.date === TODAY && a.result === 'failed');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); save(); process.exit(1); });
