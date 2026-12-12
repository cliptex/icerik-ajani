"""
Kendi sesinden Türkçe seslendirme — Chatterbox Multilingual (Resemble AI, MIT lisans).
GitHub Actions'ta CPU üzerinde çalışır. Node worker (render.mjs) çağırır.

Kullanım:
  python worker/tts.py --ref ref.wav --jobs jobs.json --out outdir
jobs.json: [{"id": "sec_-1", "text": "..."}, ...]  → outdir/<id>.wav
"""
import argparse
import json
import os
import re
import sys
import time


def _ensure_pkg_resources() -> None:
    """resemble-perth (Chatterbox filigranı) `from pkg_resources import resource_filename` yapar.
    uv ile kurulan ortamda setuptools yoksa bu import düşer, perth.PerthImplicitWatermarker None
    olur ve model 'NoneType object is not callable' ile açılmaz. Gerekirse küçük bir yedek modül koy."""
    try:
        import pkg_resources  # noqa: F401
        return
    except ImportError:
        pass
    import importlib
    import types

    def resource_filename(package: str, resource: str) -> str:
        mod = sys.modules.get(package) or importlib.import_module(package)
        return os.path.join(os.path.dirname(mod.__file__), *resource.split("/"))

    shim = types.ModuleType("pkg_resources")
    shim.resource_filename = resource_filename
    sys.modules["pkg_resources"] = shim


_ensure_pkg_resources()

import torch  # noqa: E402
import soundfile as sf  # noqa: E402

MAX_CHARS = 260  # tek üretim ~40 sn ile sınırlı; cümle grupları bu boyda tutulur


def split_text(text: str) -> list[str]:
    text = re.sub(r"\s+", " ", text).strip()
    # cümlelere böl
    sentences = re.split(r"(?<=[.!?…])\s+", text)
    chunks, cur = [], ""
    for s in sentences:
        if not s:
            continue
        # çok uzun cümleyi virgül/noktalı virgülden böl
        parts = [s] if len(s) <= MAX_CHARS else re.split(r"(?<=[,;:])\s+", s)
        for p in parts:
            while len(p) > MAX_CHARS:  # yine de uzunsa kelime sınırından kes
                cut = p.rfind(" ", 0, MAX_CHARS)
                cut = cut if cut > 50 else MAX_CHARS
                chunks.append(p[:cut].strip())
                p = p[cut:].strip()
            if len(cur) + len(p) + 1 <= MAX_CHARS:
                cur = f"{cur} {p}".strip()
            else:
                if cur:
                    chunks.append(cur)
                cur = p
    if cur:
        chunks.append(cur)
    return [c for c in chunks if re.search(r"\w", c)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--lang", default="tr")
    args = ap.parse_args()

    torch.set_num_threads(max(1, os.cpu_count() or 2))
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    t0 = time.time()
    model = ChatterboxMultilingualTTS.from_pretrained(device="cpu")
    model.prepare_conditionals(args.ref, exaggeration=0.5)
    print(f"[tts] model hazır ({time.time() - t0:.0f} sn)", flush=True)

    jobs = json.load(open(args.jobs, encoding="utf-8"))
    os.makedirs(args.out, exist_ok=True)
    pause = torch.zeros(1, int(model.sr * 0.28))  # cümle arası kısa nefes

    for job in jobs:
        chunks = split_text(job["text"])
        if not chunks:
            continue
        t1 = time.time()
        pieces = []
        for i, chunk in enumerate(chunks):
            wav = model.generate(
                chunk,
                language_id=args.lang,
                exaggeration=0.5,   # doğal anlatım
                cfg_weight=0.4,     # biraz daha sakin tempo
                temperature=0.7,
            )
            pieces.append(wav.cpu())
            pieces.append(pause)
        audio = torch.cat(pieces, dim=1)
        path = os.path.join(args.out, f"{job['id']}.wav")
        # soundfile: Windows ve Linux'ta ek ses arka ucu gerektirmeden WAV yazar
        sf.write(path, audio.squeeze(0).numpy(), model.sr, subtype="PCM_16")
        dur = audio.shape[1] / model.sr
        print(f"[tts] {job['id']}: {len(chunks)} parça, {dur:.1f} sn ses, {time.time() - t1:.0f} sn sürdü", flush=True)

    print(f"[tts] bitti ({time.time() - t0:.0f} sn)", flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # Node tarafı stderr'den okur
        print(f"[tts] HATA: {e}", file=sys.stderr, flush=True)
        raise
