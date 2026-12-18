"""
Kendi sesinden Türkçe seslendirme — Chatterbox Multilingual (Resemble AI, MIT lisans).
GitHub Actions'ta CPU üzerinde çalışır. Node worker (render.mjs) çağırır.

Kullanım:
  python worker/tts.py --ref ref.wav --jobs jobs.json --out outdir
jobs.json: [{"id": "sec_-1", "text": "..."}, ...]  → outdir/<id>.wav
"""
import os as _os
# Chatterbox/HF ilerleme çubukları saniyede yüzlerce satır basıyordu; worker penceresindeki PowerShell bunu
# işlerken işlemciyi %90+ yiyordu (bilgisayarın ısınıp kapanmasının bir sebebi). Hepsini kapat.
_os.environ.setdefault("TQDM_DISABLE", "1")
_os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
_os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
# Matematik kütüphaneleri import anında iş parçacığı havuzu kurar: sınırı import'lardan ÖNCE ver
_t = _os.environ.get("TTS_THREADS") or str(max(2, (_os.cpu_count() or 4) // 4))
for _k in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS", "NUMBA_NUM_THREADS"):
    _os.environ.setdefault(_k, _t)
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

# numba (librosa üzerinden) derlenmiş fonksiyonları önbelleğe yazar. Varsayılan yer site-packages
# içindeki __pycache__; bilgisayar aniden kapanınca bu dosyalar sıfır baytla yarım kalıp
# "UnpicklingError: invalid load key '\x00'" verir. Önbelleği kendi klasörümüzde tut ki bozulursa silebilelim.
NUMBA_CACHE = os.environ.get("NUMBA_CACHE_DIR") or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), ".numba-cache")
os.environ["NUMBA_CACHE_DIR"] = NUMBA_CACHE

from tr_numbers import normalize_tr  # noqa: E402
from tr_lexicon import apply_lexicon, spell_acronyms  # noqa: E402
import torch  # noqa: E402

# Dizüstünde ses üretimi tüm çekirdekleri saatlerce %100 kullanınca makine ısınıp aniden kapanıyordu
# (Kernel-Power 41). İş parçacığı sayısını sınırla ve süreci düşük önceliğe al: biraz yavaş ama güvenli.
_threads = int(os.environ.get("TTS_THREADS") or max(2, (os.cpu_count() or 4) // 4))
torch.set_num_threads(_threads)
torch.set_num_interop_threads(1)
if os.name == "nt":
    try:
        import ctypes
        BELOW_NORMAL = 0x00004000
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), BELOW_NORMAL)
    except Exception:  # noqa: BLE001 — öncelik ayarlanamazsa yine de çalış
        pass
COOLDOWN_SEC = float(os.environ.get("TTS_COOLDOWN_SEC", "1.5"))  # parçalar arası soğuma molası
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


def trim_artifacts(wav: "torch.Tensor", sr: int) -> "torch.Tensor":
    """Chatterbox bazen konuşma bittikten sonra kısa bir hışırtı/nefes kuyruğu üretir (ve nadiren başta).
    Enerjiye göre konuşmanın başı ve sonu bulunur; ötesi kesilir, tıklama olmasın diye yumuşak geçiş yapılır."""
    x = wav.squeeze(0)
    n = x.shape[0]
    frame, hop = int(sr * 0.02), int(sr * 0.01)
    if n < frame * 4:
        return wav
    frames = x.unfold(0, frame, hop)
    rms = frames.pow(2).mean(dim=1).sqrt()
    speech = torch.quantile(rms, 0.9).item()
    if speech <= 1e-5:
        return wav
    active = (rms > speech * 0.12).nonzero().flatten()   # konuşmanın ~18 dB altı = hışırtı/gürültü
    if active.numel() == 0:
        return wav
    start = max(0, int(active[0]) * hop - int(sr * 0.04))
    end = min(n, int(active[-1]) * hop + frame + int(sr * 0.12))
    y = x[start:end].clone()
    fin, fout = min(int(sr * 0.01), y.shape[0] // 4), min(int(sr * 0.06), y.shape[0] // 4)
    if fin > 0:
        y[:fin] *= torch.linspace(0, 1, fin)
    if fout > 0:
        y[-fout:] *= torch.linspace(1, 0, fout)
    return y.unsqueeze(0)


def compress_gaps(wav: "torch.Tensor", sr: int, max_gap: float = 0.6, keep: float = 0.3) -> "torch.Tensor":
    """Model bazen cümle içinde 5-10 sn'lik hışırtılı duraklama üretir. Konuşmanın ~18 dB altında kalan
    max_gap'ten uzun bölümler `keep` saniyeye indirilir (ortası atılır, kenarlarda yumuşak geçiş)."""
    x = wav.squeeze(0)
    n = x.shape[0]
    frame, hop = int(sr * 0.02), int(sr * 0.01)
    if n < frame * 4:
        return wav
    rms = x.unfold(0, frame, hop).pow(2).mean(dim=1).sqrt()
    speech = torch.quantile(rms, 0.9).item()
    if speech <= 1e-5:
        return wav
    quiet = (rms < speech * 0.12).tolist()
    out, pos, i = [], 0, 0
    min_frames = int(max_gap / 0.01)
    while i < len(quiet):
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < len(quiet) and quiet[j]:
            j += 1
        if j - i >= min_frames:
            a, b = i * hop, min(n, j * hop)
            half = int(sr * keep / 2)
            out.append(x[pos:a + half])
            tail = x[b - half:b].clone()
            fade = min(int(sr * 0.02), tail.shape[0])
            if fade > 0:
                tail[:fade] *= torch.linspace(0, 1, fade)
            out.append(tail)
            pos = b
        i = j
    if not out:
        return wav
    out.append(x[pos:])
    return torch.cat(out).unsqueeze(0)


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
    # Kaggle/GPU'da CUDA, dizüstünde CPU
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    model.prepare_conditionals(args.ref, exaggeration=0.5)
    print(f"[tts] model hazır ({time.time() - t0:.0f} sn)", flush=True)

    jobs = json.load(open(args.jobs, encoding="utf-8"))
    os.makedirs(args.out, exist_ok=True)
    pause = torch.zeros(1, int(model.sr * 0.28))  # cümle arası kısa nefes

    for job in jobs:
        # rakamları okunuşa çevir (model "2026", "%15", "9." okuyamıyor)
        # önce yabancı isim/kısaltma okunuşları (IMDb → ay em di bi), sonra sayılar, en son kalan kısaltmalar harf harf
        chunks = split_text(spell_acronyms(normalize_tr(apply_lexicon(job["text"], job.get("lex")))))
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
            pieces.append(compress_gaps(trim_artifacts(wav.cpu(), model.sr), model.sr))
            pieces.append(pause)
            if COOLDOWN_SEC > 0:
                time.sleep(COOLDOWN_SEC)
        audio = torch.cat(pieces, dim=1)
        path = os.path.join(args.out, f"{job['id']}.wav")
        # soundfile: Windows ve Linux'ta ek ses arka ucu gerektirmeden WAV yazar
        sf.write(path, audio.squeeze(0).numpy(), model.sr, subtype="PCM_16")
        dur = audio.shape[1] / model.sr
        print(f"[tts] {job['id']}: {len(chunks)} parça, {dur:.1f} sn ses, {time.time() - t1:.0f} sn sürdü", flush=True)

    print(f"[tts] bitti ({time.time() - t0:.0f} sn)", flush=True)


def _is_corrupt_cache_error(e: BaseException) -> bool:
    import pickle
    import traceback
    tb = "".join(traceback.format_exception(type(e), e, e.__traceback__))
    return isinstance(e, (pickle.UnpicklingError, EOFError)) and "numba" in tb


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # Node tarafı stderr'den okur
        if _is_corrupt_cache_error(e) and not os.environ.get("TTS_CACHE_RETRIED"):
            # bozuk numba önbelleği: sil ve süreci bir kez temiz başlat
            import shutil
            print(f"[tts] bozuk numba önbelleği temizleniyor: {NUMBA_CACHE}", file=sys.stderr, flush=True)
            shutil.rmtree(NUMBA_CACHE, ignore_errors=True)
            os.environ["TTS_CACHE_RETRIED"] = "1"
            import subprocess
            sys.exit(subprocess.call([sys.executable, *sys.argv]))
        print(f"[tts] HATA: {e}", file=sys.stderr, flush=True)
        raise
