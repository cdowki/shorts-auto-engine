# voice_check.py — 만든 영상의 목소리를 받아 적어 대본과 맞대어 봄 (쇼츠창 2026-12-22, 비광도기님 승인)
#
# 왜: 묶음 영상 자동화 ④ — 발음이 많이 어긋난 영상은 유튜브에 올리지 않고 메일로 알림
# 어떻게: faster-whisper(깃허브 서버에서만 돎 · 비용 0)로 받아 적고, 대본(장면표 narration)과 글자 단위로 맞대어
#        "대본 글자 중 받아쓰기와 맞은 비율"을 셈. 숫자는 대본도 받아쓰기도 빼고 셈(받아쓰기는 숫자를 아라비아 숫자·한글로 섞어 적음)
#        장면별로도 셈해 가장 낮은 장면 5개를 알려 줌
# 실행: python3 voice_check.py --mp4 out/bundle_20261222_1.mp4 --scenes jobs/bundle_20261222_1/scenes.json --out out/bundle_20261222_1_voice.json [--model medium]
# 결과(--out): { ok, ratio, min_ratio, worst:[{no, ratio, script, heard}], seconds, model, transcript }
# 끝 코드: 0 = 통과 · 1 = 기준 미달 · 2 = 실행 실패

import argparse
import difflib
import json
import os
import re
import subprocess
import sys

MIN_RATIO = 0.80        # 영상 전체: 대본 글자 중 맞은 비율이 이보다 낮으면 올리지 않음 (caption_fix.py와 같은 기준)
SCENE_MIN = 0.60        # 장면 하나라도 이보다 낮으면 올리지 않음 (12/22 합격 영상: 전체 97.5% · 가장 낮은 장면 85%)


def norm(s):
    # 한글만 남김 — 숫자·기호·띄어쓰기는 받아쓰기 표기가 들쭉날쭉해서 뺌
    return re.sub(r'[^가-힣]', '', str(s))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mp4', required=True)
    ap.add_argument('--scenes', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--model', default='medium')
    a = ap.parse_args()
    res = {'ok': False, 'model': a.model}

    def finish(code):
        with open(a.out, 'w', encoding='utf-8') as f:
            json.dump(res, f, ensure_ascii=False, indent=1)
        print(json.dumps({k: v for k, v in res.items() if k != 'transcript'}, ensure_ascii=False))
        sys.exit(code)

    try:
        sc = json.load(open(a.scenes, encoding='utf-8'))['scenes']
        # 소리는 ffmpeg로 직접 풀어 숫자 배열로 넘김 — faster-whisper의 자체 풀기(PyAV)가 서버 판과 맞지 않아 실패함(12/22 첫 자동 운행: open() metadata_errors)
        import numpy as np
        raw = subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', a.mp4, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], capture_output=True, check=True).stdout
        audio = np.frombuffer(raw, dtype=np.float32)
        from faster_whisper import WhisperModel
        model = WhisperModel(a.model, device='cpu', compute_type='int8')
        segs, info = model.transcribe(audio, language='ko', beam_size=5, vad_filter=False, condition_on_previous_text=False)
        segs = list(segs)
    except Exception as e:
        res['error'] = str(e)[:300]
        finish(2)

    heard_all = ' '.join(s.text.strip() for s in segs)
    res['seconds'] = round(info.duration, 1)
    res['transcript'] = [[round(s.start, 1), round(s.end, 1), s.text.strip()] for s in segs]

    # 영상 전체 비율
    script = ''.join(norm(s.get('narration', '')) for s in sc)
    heard = norm(heard_all)
    sm = difflib.SequenceMatcher(None, script, heard, autojunk=False)
    matched = sum(b.size for b in sm.get_matching_blocks())
    res['ratio'] = round(matched / max(1, len(script)), 3)

    # 장면별 비율 — 대본 글자 위치를 장면별로 나눠, 맞은 글자가 어느 장면에 떨어지는지 셈
    bounds = []
    pos = 0
    for s in sc:
        n = len(norm(s.get('narration', '')))
        bounds.append((pos, pos + n))
        pos += n
    hit = [0] * len(sc)
    for b in sm.get_matching_blocks():
        for k in range(b.a, b.a + b.size):
            for i, (s0, s1) in enumerate(bounds):
                if s0 <= k < s1:
                    hit[i] += 1
                    break
    per = []
    for i, s in enumerate(sc):
        n = bounds[i][1] - bounds[i][0]
        r = hit[i] / n if n else 1.0
        per.append({'no': s.get('no', i + 1), 'ratio': round(r, 2), 'script': s.get('narration', '')})
    worst = sorted(per, key=lambda x: x['ratio'])[:5]
    res['min_ratio'] = worst[0]['ratio'] if worst else 1.0
    res['worst'] = worst
    res['ok'] = res['ratio'] >= MIN_RATIO and res['min_ratio'] >= SCENE_MIN
    res['rule'] = f'전체 {MIN_RATIO * 100:.0f}% 이상 · 장면마다 {SCENE_MIN * 100:.0f}% 이상'
    finish(0 if res['ok'] else 1)


if __name__ == '__main__':
    main()
