# yt_upload.py — 긴 영상 한 편을 유튜브에 올림 (쇼츠창 2026-11-05)
#
# run_daily.js가 부름. 쇼츠(render_shorts.py)와 같은 열쇠·같은 방식으로 올림 — 새 외부 서비스 없음.
#   python3 yt_upload.py --file out/20261105_r1.mp4 --title "쇼츠 제목" --desc-file jobs/20261105_r1/yt_desc.txt [--dry-run]
#   --dry-run : 올리지 않고, 열쇠가 맞는지(토큰 새로 받기)와 올릴 내용만 확인
# 비밀값(환경 변수, 이름만): GOOGLE_OAUTH_CLIENT_ID · GOOGLE_OAUTH_CLIENT_SECRET · YOUTUBE_REFRESH_TOKEN — 값은 찍지 않음
# 마지막 줄에 결과를 한 줄 JSON으로 찍음: {"ok": true, "url": "https://youtu.be/..."} / {"ok": false, "error": "..."}
# 끝 코드: 0 = 올림(또는 시험 통과) · 1 = 실패

import argparse
import json
import os
import sys

PRIVACY = 'public'      # 11/5 비광도기님 결정: 바로 공개 (막는 조건은 run_daily.js가 봄)
CATEGORY = '22'         # 쇼츠와 같음 (22 = 인물/블로그)


def done(ok, **kw):
    print(json.dumps({'ok': ok, **kw}, ensure_ascii=False))
    sys.exit(0 if ok else 1)


def add_caption(youtube, vid, a):
    # 영상에 우리 자막(맞춤법대로)을 올림 — 실패해도 영상 올리기는 성공으로 둠 (12/15 쇼츠창)
    from googleapiclient.http import MediaFileUpload
    use_srt = bool(a.srt and os.path.exists(a.srt) and os.path.getsize(a.srt) > 20)
    path = a.srt if use_srt else (a.transcript if a.transcript and os.path.exists(a.transcript) else '')
    if not path:
        return '자막 파일 없음 — 자막 안 올림'
    try:
        body = {'snippet': {'videoId': vid, 'language': 'ko', 'name': '한국어', 'isDraft': False}}
        media = MediaFileUpload(path, mimetype='application/octet-stream', resumable=False)
        youtube.captions().insert(part='snippet', body=body, media_body=media, sync=not use_srt).execute()
        return '자막 올림' + ('' if use_srt else ' (유튜브 자동 맞춤)')
    except Exception as e:
        msg = str(e)
        if 'insufficient' in msg.lower() or 'scope' in msg.lower() or ' 403' in msg or '403 ' in msg:
            return '자막 못 올림 — 유튜브 열쇠에 자막 권한이 없음(새 열쇠 필요)'
        return '자막 못 올림: ' + msg[:150]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--file', default='')
    ap.add_argument('--title', required=True)
    ap.add_argument('--desc-file', default='')
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--srt', default='')            # 시각이 든 자막 파일(영상 만들 때 같이 만든 것) — 12/15
    ap.add_argument('--transcript', default='')     # 시각 없는 대본 글 — 유튜브가 소리에 맞춰 자동으로 시각을 붙임(sync)
    ap.add_argument('--caption-only', action='store_true')   # 이미 올린 영상에 자막만 올림 (--video-id 필요)
    ap.add_argument('--video-id', default='')
    ap.add_argument('--privacy', default=PRIVACY, choices=['public', 'private', 'unlisted'])   # 묶음 영상은 비공개로 먼저 올려 확인 (12/22)
    ap.add_argument('--set-privacy', default='', choices=['', 'public', 'private', 'unlisted'])   # 이미 올린 영상(--video-id)의 공개 범위만 바꿈 (12/22 묶음 영상 24시간 뒤 공개)
    a = ap.parse_args()

    title = ' '.join(str(a.title).replace('<', '').replace('>', '').split())[:95]
    desc = ''
    if a.desc_file and os.path.exists(a.desc_file):
        with open(a.desc_file, encoding='utf-8') as f:
            desc = f.read().replace('<', '').replace('>', '').strip()[:4900]

    if not title and not a.set_privacy:
        done(False, error='제목이 비어 있음')
    if not a.caption_only and not a.set_privacy and (not os.path.exists(a.file) or os.path.getsize(a.file) < 100 * 1024):
        done(False, error='영상 파일이 없거나 너무 작음')

    cid = os.environ.get('GOOGLE_OAUTH_CLIENT_ID')
    csec = os.environ.get('GOOGLE_OAUTH_CLIENT_SECRET')
    rtok = os.environ.get('YOUTUBE_REFRESH_TOKEN')
    if not (cid and csec and rtok):
        done(False, error='유튜브 열쇠(GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / YOUTUBE_REFRESH_TOKEN)가 없음')

    try:
        from google.oauth2.credentials import Credentials
        from google.auth.transport.requests import Request
        from googleapiclient.discovery import build
        from googleapiclient.http import MediaFileUpload
    except Exception as e:
        done(False, error=f'구글 라이브러리 없음: {e}')

    cred = Credentials(
        token=None, refresh_token=rtok, token_uri='https://oauth2.googleapis.com/token',
        client_id=cid, client_secret=csec,   # 12/15: 권한 범위를 정해 두지 않음 — 열쇠를 받을 때 허락한 권한(올리기·자막)을 그대로 씀
    )

    if a.set_privacy:
        if not a.video_id:
            done(False, error='--set-privacy 에는 --video-id 가 필요함')
        try:
            youtube = build('youtube', 'v3', credentials=cred)
            cur = youtube.videos().list(part='status', id=a.video_id).execute().get('items', [])
            if not cur:
                done(False, error='영상을 찾지 못함')
            st = cur[0].get('status', {})
            body = {'id': a.video_id, 'status': {'privacyStatus': a.set_privacy,
                                                   'selfDeclaredMadeForKids': st.get('selfDeclaredMadeForKids', False),
                                                   'containsSyntheticMedia': st.get('containsSyntheticMedia', True),
                                                   'embeddable': st.get('embeddable', True),
                                                   'publicStatsViewable': st.get('publicStatsViewable', True),
                                                   'license': st.get('license', 'youtube')}}
            if a.dry_run:
                done(True, url=f'https://youtu.be/{a.video_id}', dry=True, before=st.get('privacyStatus', ''))
            youtube.videos().update(part='status', body=body).execute()
            done(True, url=f'https://youtu.be/{a.video_id}', before=st.get('privacyStatus', ''), privacy=a.set_privacy)
        except Exception as e:
            done(False, error=str(e)[:300])

    print(f'제목: {title}')
    print(f'설명: {desc.splitlines()[0] if desc else "(없음)"} … ({len(desc)}자)')
    if a.caption_only:
        if not a.video_id:
            done(False, error='--caption-only 에는 --video-id 가 필요함')
        try:
            youtube = build('youtube', 'v3', credentials=cred)
        except Exception as e:
            done(False, error=str(e)[:300])
        cap = add_caption(youtube, a.video_id, a)
        done(cap.startswith('자막 올림'), url=f'https://youtu.be/{a.video_id}', caption=cap)

    print(f'공개 범위: {a.privacy} · AI 표시: 켬 · 아동용 아님 · 파일 {round(os.path.getsize(a.file) / 1048576, 1)}MB')

    if a.dry_run:
        try:
            cred.refresh(Request())
        except Exception as e:
            done(False, error=f'열쇠 확인 실패(토큰 새로 받기): {str(e)[:200]}')
        print('시험: 열쇠 확인 통과 — 올리지 않음')
        done(True, url='', dry=True)

    body = {
        'snippet': {'title': title, 'description': desc, 'tags': [], 'categoryId': CATEGORY},
        'status': {'privacyStatus': a.privacy, 'selfDeclaredMadeForKids': False, 'containsSyntheticMedia': True},
    }
    try:
        youtube = build('youtube', 'v3', credentials=cred)
        media = MediaFileUpload(a.file, mimetype='video/mp4', resumable=True, chunksize=-1)
        req = youtube.videos().insert(part='snippet,status', body=body, media_body=media)
        resp = None
        while resp is None:
            _, resp = req.next_chunk()
        vid = resp.get('id')
        if not vid:
            done(False, error='올렸지만 영상 번호를 못 받음')
        cap = add_caption(youtube, vid, a)
        print(cap)
        done(True, url=f'https://youtu.be/{vid}', caption=cap)
    except Exception as e:
        done(False, error=str(e)[:300])


if __name__ == '__main__':
    main()
