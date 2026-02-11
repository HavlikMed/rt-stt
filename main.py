#!/usr/bin/env python3
"""Real-time speech-to-text dictation using ElevenLabs Scribe v2 Realtime.
Transcribes microphone input, corrects with Claude, types at cursor.
"""

import asyncio
import base64
import json
import os
import queue
import subprocess
import sys
import wave
from datetime import datetime

import anthropic
import numpy as np
import sounddevice as sd
import websockets

ELEVENLABS_API_KEY = os.environ.get("ELEVENLABS_API_KEY", "")
ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY", "")
WS_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime"
SAMPLE_RATE = 16000
CHUNK_DURATION_MS = 100
CHUNK_SAMPLES = int(SAMPLE_RATE * CHUNK_DURATION_MS / 1000)
MODEL_ID = "scribe_v2_realtime"

SYSTEM_PROMPT = """\
Te egy radiológiai leletíró asszisztens vagy. A felhasználó diktál, és egy STT rendszer \
nyers szöveget ad. A te feladatod CSAK a szöveg javítása:

- Javítsd az orvosi szakkifejezéseket (pl. "duktus koradók húz" → "ductus choledochus")
- Javítsd a helyesírást és nyelvtant
- Tartsd meg az eredeti struktúrát és jelentést
- NE adj hozzá semmit, NE hagyj ki semmit
- NE magyarázz, CSAK a javított szöveget add vissza
- Formázási utasításokat hajtsd végre (pl. "új sor" → tényleges sortörés, "pont" → .)
- "vessző" → ,

Gyakori radiológiai kifejezések amikre figyelj:
ductus choledochus, parenchima, processus vermiformis, diverticulosis, atherosclerosis,
epeút-tágulat, üregrendszeri tágulat, mellékvesetalp, hasnyálmirigy ábrázolhatósága,
sugárfogó kő, diarization, homogén, heterogén, echószegény, echódús, echómentes,
kalcifikáció, lézió, góc, terime, infiltrátum, pleurális folyadék, pneumothorax,
hepatomegalia, splenomegalia, cholecystolithiasis, nephrolithiasis, hydronephrosis\
"""

audio_queue: queue.Queue[bytes] = queue.Queue()
recorded_frames: list[bytes] = []
claude_client: anthropic.AsyncAnthropic | None = None


def paste_text(text: str):
    """Paste text at cursor via clipboard (xclip + Ctrl+V)."""
    if not text:
        return
    p = subprocess.Popen(["xclip", "-selection", "clipboard"],
                         stdin=subprocess.PIPE)
    p.communicate(text.encode("utf-8"))
    subprocess.run(["xdotool", "key", "--clearmodifiers", "ctrl+v"], check=False)


async def correct_text(raw: str) -> str:
    """Send raw STT text through Claude Haiku for correction."""
    if not claude_client:
        return raw
    try:
        resp = await claude_client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=1024,
            system=SYSTEM_PROMPT,
            messages=[{"role": "user", "content": raw}],
        )
        return resp.content[0].text
    except Exception as e:
        print(f"[llm error] {e}", file=sys.stderr)
        return raw


def audio_callback(indata: np.ndarray, frames: int, time_info, status):
    if status:
        print(f"[audio] {status}", file=sys.stderr)
    pcm = (indata[:, 0] * 32767).astype(np.int16).tobytes()
    audio_queue.put(pcm)
    recorded_frames.append(pcm)


def save_recording(output_dir: str):
    if not recorded_frames:
        return
    os.makedirs(output_dir, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    path = os.path.join(output_dir, f"recording_{ts}.wav")
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)  # 16-bit
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(b"".join(recorded_frames))
    print(f"[saved] {path}")


async def send_audio(ws):
    loop = asyncio.get_event_loop()
    while True:
        pcm = await loop.run_in_executor(None, audio_queue.get)
        msg = {
            "message_type": "input_audio_chunk",
            "audio_base_64": base64.b64encode(pcm).decode("utf-8"),
            "commit": False,
            "sample_rate": SAMPLE_RATE,
        }
        await ws.send(json.dumps(msg))


async def receive_transcripts(ws):
    async for raw in ws:
        msg = json.loads(raw)
        msg_type = msg.get("message_type", "")

        if msg_type == "session_started":
            print(f"[session] {msg.get('session_id', '')}")

        elif msg_type == "partial_transcript":
            text = msg.get("text", "")
            if text:
                sys.stdout.write(f"\r[partial] {text}   ")
                sys.stdout.flush()

        elif msg_type in ("committed_transcript", "committed_transcript_with_timestamps"):
            text = msg.get("text", "")
            if text.strip():
                print(f"\r[stt] {text}")
                corrected = await correct_text(text)
                paste_text(corrected + " ")
                if corrected != text:
                    print(f"[corrected] {corrected}")

        elif msg_type.endswith("error") or msg_type in (
            "quota_exceeded", "rate_limited", "auth_error",
        ):
            print(f"[error] {msg.get('error', msg_type)}", file=sys.stderr)


async def run(duration: float = 0):
    global claude_client

    if not ELEVENLABS_API_KEY:
        print("Set ELEVENLABS_API_KEY environment variable", file=sys.stderr)
        sys.exit(1)

    if ANTHROPIC_API_KEY:
        claude_client = anthropic.AsyncAnthropic(api_key=ANTHROPIC_API_KEY)
        print("[llm] Claude Haiku correction enabled")
    else:
        print("[llm] No ANTHROPIC_API_KEY — raw STT output only")

    params = {
        "model_id": MODEL_ID,
        "commit_strategy": "vad",
        "vad_silence_threshold_secs": "1.5",
        "audio_format": "pcm_16000",
        "language_code": "hu",
    }
    query = "&".join(f"{k}={v}" for k, v in params.items())
    url = f"{WS_URL}?{query}"
    headers = {"xi-api-key": ELEVENLABS_API_KEY}

    print("Connecting to ElevenLabs...")
    async with websockets.connect(url, additional_headers=headers, ping_interval=20) as ws:
        print("Connected! Speaking now types at cursor. Ctrl+C to stop.")
        print("--- Switch to your target window within 3 seconds ---")
        await asyncio.sleep(3)

        stream = sd.InputStream(
            samplerate=SAMPLE_RATE,
            channels=1,
            dtype="float32",
            blocksize=CHUNK_SAMPLES,
            callback=audio_callback,
        )
        stream.start()

        try:
            tasks = [
                asyncio.create_task(send_audio(ws)),
                asyncio.create_task(receive_transcripts(ws)),
            ]
            if duration > 0:
                tasks.append(asyncio.create_task(asyncio.sleep(duration)))
                done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for t in pending:
                    t.cancel()
            else:
                await asyncio.gather(*tasks)
        finally:
            stream.stop()
            stream.close()
            save_recording("recordings")
            print("\nStopping...")


def main():
    import argparse
    parser = argparse.ArgumentParser(description="Real-time STT dictation")
    parser.add_argument("-d", "--duration", type=float, default=0,
                        help="Run for N seconds (0 = indefinite)")
    args = parser.parse_args()

    try:
        asyncio.run(run(args.duration))
    except KeyboardInterrupt:
        pass
    print("Done.")


if __name__ == "__main__":
    main()
