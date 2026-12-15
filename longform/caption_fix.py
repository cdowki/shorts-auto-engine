# caption_fix.py — 이미 올린 긴 영상에 "시각을 맞춘 우리 자막"을 붙임 (쇼츠창 2026-12-15, 비광도기님 승인)
#
# 왜: 시각 없이 대본만 보내 유튜브가 맞추게 한 방식(sync)은 한국어에서 화면에 나오지 않았음(12/15 20261214_r3 실측 —
#     영상 자막 목록에 "한국어 (자동 생성됨)"만 있음). 그래서 시각을 우리가 붙여 .srt로 올림.
# 어떻게: 릴리스 영상의 소리를 받아쓰기(faster-whisper, 낱말 시각)로 읽어 "말이 나오는 시각"만 얻고,
#        글은 장면표 대본(맞춤법대로)을 씀. 대본과 받아쓰기를 글자 단위로 맞대어 각 자막 줄의 시작·끝 시각을 정함.
# 실행(깃허브 caption-fix.yml이 부름):
#   python3 longform/caption_fix.py --posts 20261214_r3 --mode make
#   --mode check  : 유튜브 자막 목록·상태와 영상 길이만 봄(받아쓰기 안 함)
#   --mode make   : check + 받아쓰기 + 자막 파일 만듦(longform/captions/<글>.srt · <글>_미리보기.txt) — 유튜브에 안 올림
#   --mode upload : make + 유튜브에 올림. 우리가 전에 올린 한국어 자막(자동 생성 아닌 것)이 있으면 그것을 새 파일로 바꿈(두 개 안 생기게),
#                   없으면 새로 올림. 맞은 글자 비율이 낮거나 영상 길이가 다르면 올리지 않음
# 비밀값(환경 변수, 이름만): GOOGLE_OAUTH_CLIENT_ID · GOOGLE_OAUTH_CLIENT_SECRET · YOUTUBE_REFRESH_TOKEN · GH_TOKEN · GH_REPOSITORY
# 값은 화면·기록 어디에도 찍지 않음
# 끝 코드: 0 = 모두 정상 · 1 = 한 편이라도 못 함

import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import urllib.request
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
KST = timezone(timedelta(hours=9))
MIN_MATCH = 0.80        # 대본 글자 중 받아쓰기와 맞은 비율이 이보다 낮으면 올리지 않음
MAX_LEN_GAP = 1.5       # 릴리스 영상과 유튜브 영상 길이 차이(초)가 이보다 크면 올리지 않음(다른 판일 수 있음)
CUE_MAX = 34            # 자막 한 줄 묶음 최대 글자 수(쉼표 구절을 이만큼까지 묶음)
AUTO_MAX = 8            # 매일 예약(--posts auto)이 한 번에 처리하는 편수 — 유튜브 하루 한도 10,000 중 자막 1편 약 550 (12/15 실측)


def now():
    return datetime.now(KST).strftime('%Y-%m-%d %H:%M')


def norm(s):
    return re.sub(r'[^0-9A-Za-z가-힣]', '', str(s))


# ── 대본을 자막 줄로 나눔 ─────────────────────────────
def cues_from_script(scenes):
    out = []
    for sc in scenes:
        text = ' '.join(str(sc.get('narration', '')).split())
        for sent in [x for x in re.split(r'(?<=[.?!])\s+', text) if x]:
            parts = [x for x in re.split(r'(?<=,)\s+', sent) if x]
            cur = ''
            for p in parts:
                if cur and len(cur) + 1 + len(p) > CUE_MAX:
                    out.append(cur)
                    cur = p
                else:
                    cur = (cur + ' ' + p).strip()
            if cur:
                out.append(cur)
    # 한 줄이 너무 길면(쉼표 없는 긴 문장) 가운데 가까운 띄어쓰기에서 나눔
    res = []
    for c in out:
        while len(c) > CUE_MAX + 10:
            mid = len(c) // 2
            sp = [m.start() for m in re.finditer(' ', c)]
            if not sp:
                break
            k = min(sp, key=lambda x: abs(x - mid))
            res.append(c[:k])
            c = c[k + 1:]
        res.append(c)
    return res


# ── 대본 줄과 받아쓰기 낱말 시각을 맞댐 ─────────────────────
def align(cues, words, total):
    # words: [(start, end, text)]
    S, s_cue = '', []
    for i, c in enumerate(cues):
        n = norm(c)
        S += n
        s_cue += [i] * len(n)
    A, a_word = '', []
    for j, (_, _, t) in enumerate(words):
        n = norm(t)
        A += n
        a_word += [j] * len(n)
    sm = difflib.SequenceMatcher(None, S, A, autojunk=False)
    s2a = {}
    for b in sm.get_matching_blocks():
        for k in range(b.size):
            s2a[b.a + k] = b.b + k
    ratio = len(s2a) / max(1, len(S))
    first, last = {}, {}
    for si, ai in sorted(s2a.items()):
        ci = s_cue[si]
        w = a_word[ai]
        if ci not in first:
            first[ci] = words[w][0]
        last[ci] = words[w][1]
    n = len(cues)
    st = [first.get(i) for i in range(n)]
    en = [last.get(i) for i in range(n)]
    # 맞은 글자가 없는 줄은 앞뒤 줄 사이에 글자 수 비율로 끼움
    lens = [max(1, len(norm(c))) for c in cues]
    i = 0
    while i < n:
        if st[i] is not None:
            i += 1
            continue
        j = i
        while j < n and st[j] is None:
            j += 1
        a = en[i - 1] if i > 0 and en[i - 1] is not None else 0.0
        b = st[j] if j < n else total
        tot = sum(lens[i:j])
        acc = 0
        for k in range(i, j):
            st[k] = a + (b - a) * acc / tot
            acc += lens[k]
            en[k] = a + (b - a) * acc / tot
        i = j
    rows = []
    for i in range(n):
        s0 = st[i]
        if rows and s0 < rows[-1][0] + 0.3:
            s0 = rows[-1][0] + 0.3
        rows.append([s0, en[i] if en[i] is not None else s0 + 1.0, cues[i]])
    for i in range(n):
        nxt = rows[i + 1][0] if i + 1 < n else total
        e = min(max(rows[i][1] + 0.3, rows[i][0] + 0.8), nxt - 0.05)
        rows[i][1] = max(e, rows[i][0] + 0.3)
    return rows, ratio


def srt_t(x):
    ms = int(round(max(0.0, x) * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d},{ms:03d}'


def write_srt(rows, path):
    with open(path, 'w', encoding='utf-8') as f:
        for k, (a, b, t) in enumerate(rows, 1):
            f.write(f'{k}\n{srt_t(a)} --> {srt_t(b)}\n{t}\n\n')


# ── 깃허브 릴리스 영상 ─────────────────────────────
def gh_json(url):
    req = urllib.request.Request(url, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'caption-fix'})
    tok = os.environ.get('GH_TOKEN')
    if tok:
        req.add_header('Authorization', 'Bearer ' + tok)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode('utf-8'))


def get_release_mp4(post, dest):
    repo = os.environ.get('GH_REPOSITORY', 'cdowki/shorts-auto-engine')
    rel = gh_json(f'https://api.github.com/repos/{repo}/releases/tags/longform-{post}')
    assets = sorted([a for a in rel.get('assets', []) if a.get('name', '').endswith('.mp4')], key=lambda a: a.get('created_at', ''), reverse=True)
    if not assets:
        raise RuntimeError('릴리스에 영상이 없음')
    subprocess.run(['curl', '-sfL', '-o', dest, assets[0]['browser_download_url']], check=True, timeout=600)
    return assets[0]['name']


def media_sec(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True)
    return float(r.stdout.strip() or 0)


def iso_sec(d):
    m = re.fullmatch(r'P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?', d or '')
    if not m:
        return 0
    h, mi, s = (int(x or 0) for x in m.groups())
    return h * 3600 + mi * 60 + s


# ── 유튜브 ─────────────────────────────────────
def youtube():
    from google.oauth2.credentials import Credentials
    from googleapiclient.discovery import build
    cid = os.environ.get('GOOGLE_OAUTH_CLIENT_ID')
    csec = os.environ.get('GOOGLE_OAUTH_CLIENT_SECRET')
    rtok = os.environ.get('YOUTUBE_REFRESH_TOKEN')
    if not (cid and csec and rtok):
        raise RuntimeError('유튜브 열쇠가 없음')
    cred = Credentials(token=None, refresh_token=rtok, token_uri='https://oauth2.googleapis.com/token', client_id=cid, client_secret=csec)
    return build('youtube', 'v3', credentials=cred, cache_discovery=False)


def list_tracks(yt, vid):
    r = yt.captions().list(part='snippet', videoId=vid).execute()
    out = []
    for it in r.get('items', []):
        s = it.get('snippet', {})
        out.append({'id': it.get('id'), 'lang': s.get('language'), 'name': s.get('name'), 'kind': s.get('trackKind'),
                    'status': s.get('status'), 'draft': s.get('isDraft'), 'updated': s.get('lastUpdated'), 'reason': s.get('failureReason', '')})
    return out


def transcribe(wav, model_name):
    from faster_whisper import WhisperModel
    model = WhisperModel(model_name, device='cpu', compute_type='int8')
    segs, info = model.transcribe(wav, language='ko', beam_size=5, vad_filter=False, condition_on_previous_text=False, word_timestamps=True)
    words = []
    for s in segs:
        for w in (s.words or []):
            words.append((float(w.start), float(w.end), w.word))
    return words, float(info.duration)


def one(post, mode, model_name, done, yt, auto=False):
    lines = [f'# {post} 자막 맞추기 ({mode}{" · 매일 예약" if auto else ""}, {now()} KST)']
    rec = done.get(post) or {}
    url = rec.get('youtube', '')
    vid = (re.search(r'youtu\.be/([\w-]{6,})', url) or [None, None])[1]
    if not vid:
        return False, lines + ['유튜브에 올린 기록이 없음 — 건너뜀']
    lines.append(f'유튜브 {url}')
    tracks = list_tracks(yt, vid)
    lines.append('유튜브 자막 목록:')
    for t in tracks:
        lines.append(f"  - {t['lang']} · {t['name'] or '(이름 없음)'} · 종류 {t['kind']} · 상태 {t['status']}{' · 실패 이유 ' + t['reason'] if t['reason'] else ''} · 초안 {t['draft']} · {t['updated']}")
    if not tracks:
        lines.append('  (없음)')
    v = yt.videos().list(part='contentDetails,snippet', id=vid).execute().get('items', [])
    yt_sec = iso_sec(v[0]['contentDetails']['duration']) if v else 0
    lang = v[0]['snippet'].get('defaultAudioLanguage') or v[0]['snippet'].get('defaultLanguage') if v else ''
    lines.append(f'유튜브 영상 길이 {yt_sec}초 · 영상 언어 {lang or "(정해지지 않음)"}')
    if mode == 'check':
        return True, lines
    # 매일 예약: 우리 한국어 자막이 이미 제공 중이면(새 영상은 올릴 때 .srt가 같이 감) 다시 올리지 않고 기록만
    if auto and mode == 'upload' and any(t['kind'] != 'asr' and (t['lang'] or '').startswith('ko') and t['status'] == 'serving' for t in tracks):
        rec['caption'] = f"{datetime.now(KST).strftime('%Y%m%d%H%M')} 이미 있음(올린 때 같이 감)"
        done[post] = rec
        return True, lines + ['우리 자막이 이미 제공 중 — 다시 올리지 않음']

    sp = os.path.join(HERE, 'jobs', post, 'scenes.json')
    if not os.path.exists(sp):
        return False, lines + ['장면표(scenes.json)가 없음 — 건너뜀']
    scenes = json.load(open(sp, encoding='utf-8')).get('scenes', [])
    os.makedirs('work', exist_ok=True)
    mp4 = os.path.join('work', post + '.mp4')
    wav = os.path.join('work', post + '.wav')
    name = get_release_mp4(post, mp4)
    rel_sec = media_sec(mp4)
    lines.append(f'릴리스 영상 {name} · {rel_sec:.1f}초')
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', mp4, '-vn', '-ac', '1', '-ar', '16000', wav], check=True)
    words, dur = transcribe(wav, model_name)
    cues = cues_from_script(scenes)
    rows, ratio = align(cues, words, dur or rel_sec)
    os.makedirs(os.path.join(HERE, 'captions'), exist_ok=True)
    srt = os.path.join(HERE, 'captions', post + '.srt')
    write_srt(rows, srt)
    lines.append(f'자막 {len(rows)}줄 · 대본 글자 중 받아쓰기와 맞은 비율 {ratio * 100:.1f}% · 받아쓰기 낱말 {len(words)}개')
    lines.append('')
    lines.append('## 자막 미리보기 (시작 → 끝 · 글)')
    for a, b, t in rows:
        lines.append(f'{srt_t(a)[3:]} → {srt_t(b)[3:]}  {t}')
    lines.append('')
    ok_up = True
    if ratio < MIN_MATCH:
        ok_up = False
        lines.append(f'맞은 비율이 {MIN_MATCH * 100:.0f}%보다 낮음 — 올리지 않음')
    if yt_sec and abs(yt_sec - rel_sec) > MAX_LEN_GAP:
        ok_up = False
        lines.append(f'릴리스 영상({rel_sec:.1f}초)과 유튜브 영상({yt_sec}초) 길이가 다름 — 다른 판일 수 있어 올리지 않음')
    if mode != 'upload':
        lines.append('만들기만 함 — 유튜브에 안 올림')
        return ok_up, lines
    if not ok_up:
        rec['captionFail'] = f"{datetime.now(KST).strftime('%Y%m%d%H%M')} {lines[-1][:80]}"   # 매일 예약이 같은 글에서 막혀 맴돌지 않게
        done[post] = rec
        return False, lines

    from googleapiclient.http import MediaFileUpload
    mine = [t for t in tracks if t['kind'] != 'asr' and (t['lang'] or '').startswith('ko')]
    media = MediaFileUpload(srt, mimetype='application/octet-stream', resumable=False)
    if mine:
        tid = mine[0]['id']
        yt.captions().update(part='snippet', body={'id': tid, 'snippet': {'isDraft': False}}, media_body=media, sync=False).execute()
        lines.append(f'유튜브 자막 바꿈(전에 올린 한국어 자막을 새 파일로) — 자막 번호 끝 {tid[-6:]}')
        if len(mine) > 1:
            lines.append(f'참고: 우리가 올린 한국어 자막이 {len(mine)}개 있음 — 첫 번째만 바꿈')
    else:
        body = {'snippet': {'videoId': vid, 'language': 'ko', 'name': '한국어', 'isDraft': False}}
        yt.captions().insert(part='snippet', body=body, media_body=media, sync=False).execute()
        lines.append('유튜브 자막 새로 올림')
    after = list_tracks(yt, vid)
    lines.append('올린 뒤 자막 목록:')
    for t in after:
        lines.append(f"  - {t['lang']} · {t['name'] or '(이름 없음)'} · 종류 {t['kind']} · 상태 {t['status']} · 초안 {t['draft']}")
    rec['caption'] = f"{datetime.now(KST).strftime('%Y%m%d%H%M')} 시각 맞춘 자막"
    done[post] = rec
    return True, lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--posts', required=True)
    ap.add_argument('--mode', default='make', choices=['check', 'make', 'upload'])
    ap.add_argument('--model', default='medium')
    a = ap.parse_args()
    done_path = os.path.join(HERE, 'done.json')
    done = json.load(open(done_path, encoding='utf-8'))
    auto = a.posts.strip().lower() in ('', 'auto')
    if auto:
        # 매일 예약(12/15 비광도기님 승인): 유튜브에 올렸고 아직 자막 기록·실패 기록이 없는 글을 오래된 것부터 AUTO_MAX편
        posts = sorted(k for k, v in done.items() if v.get('youtube') and not v.get('caption') and not v.get('captionFail'))[:AUTO_MAX]
        print(f'매일 예약 — 남은 대상 중 이번에 {len(posts)}편: {", ".join(posts) or "없음"}')
        if not posts:
            print('할 일 없음 — 지난 긴 영상 자막 모두 끝')
            sys.exit(0)
    else:
        posts = [x for x in re.split(r'[\s,]+', a.posts) if re.fullmatch(r'\d{8}_r\d+', x)][:10]
    if not posts:
        print('글 번호가 없음')
        sys.exit(1)
    yt = youtube()
    all_ok = True
    stop = ''
    for p in posts:
        if stop:
            print(f'# {p} — {stop}, 다음 실행에')
            continue
        try:
            ok, lines = one(p, a.mode, a.model, done, yt, auto=auto)
        except Exception as e:
            ok, lines = False, [f'# {p}', f'오류: {str(e)[:300]}']
            if 'quota' in str(e).lower():
                stop = '유튜브 하루 한도에 걸려 멈춤'
        all_ok = all_ok and ok
        text = '\n'.join(lines)
        print(text, flush=True)
        os.makedirs(os.path.join(HERE, 'captions'), exist_ok=True)
        with open(os.path.join(HERE, 'captions', p + '_미리보기.txt'), 'w', encoding='utf-8') as f:
            f.write(text + '\n')
    if a.mode == 'upload':
        with open(done_path, 'w', encoding='utf-8') as f:
            json.dump(done, f, ensure_ascii=False, indent=1)
    sys.exit(0 if all_ok else 1)


if __name__ == '__main__':
    main()
