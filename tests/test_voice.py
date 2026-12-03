"""PC voice path: radio call -> WAV from the voice engine -> audio URL served to the iPad."""
import asyncio
import io
import json
import math
import struct
import wave

from race_engineer.engineer.engine import to_speech
from race_engineer.server import FRONTEND_DIR, Hub
from race_engineer.storage import Store
from race_engineer.tts import Voice, create
from race_engineer.webserver import WebServer


class ToneVoice(Voice):
    """Stands in for the Windows voice: a short tone per call."""

    available = True

    def __init__(self):
        self.spoken = []

    def synth(self, text):
        self.spoken.append(text)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1), w.setsampwidth(2), w.setframerate(16000)
            w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(i / 8))) for i in range(4000)))
        return buf.getvalue()


def test_radio_call_gets_audio_and_is_served():
    async def scenario():
        voice = ToneVoice()
        hub = Hub(Store(None), voice=voice)
        sent = []

        class FakeWs:
            async def send_str(self, text):
                sent.append(json.loads(text))

        hub.clients.add(FakeWs())
        loop_task = asyncio.create_task(hub._radio_loop())
        hub.engineer.say("test", "Rádio check, Verstappen je P2.", prio=1)
        for _ in range(50):
            await asyncio.sleep(0.01)
            if sent:
                break
        loop_task.cancel()
        msg = sent[-1]["d"]
        assert sent[-1]["t"] == "radio" and msg["audio"].startswith("/audio/")
        assert voice.spoken == ["Rádio ček, Ferstapen je pé 2."]  # the voice gets the phonetic text

        server = await WebServer(FRONTEND_DIR, hub.ws_handler, {"/audio/": hub.audio}).start("127.0.0.1", 0)
        port = server.sockets[0].getsockname()[1]
        async with server:
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(f"GET {msg['audio']} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
            response = await reader.read()
            writer.close()
            assert response.startswith(b"HTTP/1.1 200") and b"audio/wav" in response and b"RIFF" in response
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            writer.write(b"GET /audio/../../secret HTTP/1.1\r\nHost: x\r\n\r\n")
            assert (await reader.read()).startswith(b"HTTP/1.1 404")
            writer.close()

    asyncio.run(scenario())


def test_without_windows_the_ipad_speaks():
    voice = create(Store(None).root or __import__("pathlib").Path("."), enabled=True)
    assert not voice.available and voice.status()["error"]


def test_speech_text_is_phonetic_but_screen_text_is_not():
    assert to_speech("Safety car, safety car. VSC, DRS.") == "Sejfty kár, sejfty kár. vé es cé, dé er es."
    assert to_speech("0:59.533 a 1:23.456") == "59,5 a 1 23,4"
    assert to_speech("Nejvíc ztrácíš v Z3. Z12 dobrá, P10.") == "Nejvíc ztrácíš v zatáčce 3. zatáčka 12 dobrá, pé 10."


class FakePowerShell:
    """Stands in for powershell.exe: answers the line protocol, with a UTF-8 BOM in front like Windows PowerShell."""

    def __init__(self, *args, **kwargs):
        import queue
        self.out = queue.Queue()
        self.out.put("﻿READY\n")
        self.stdin = self
        self.stdout = iter(self.out.get, None)
        self.returncode = None

    def write(self, line):
        cmd = line.split(" ")[0].strip()
        if cmd == "VOICES":
            voices = [{"name": "Microsoft Zuzana", "lang": "cs-CZ", "gender": "Female"},
                      {"name": "Microsoft Jakub", "lang": "cs-CZ", "gender": "Male"},
                      {"name": "Microsoft David", "lang": "en-US", "gender": "Male"}]
            self.out.put("JSON " + json.dumps(voices) + "\n")
        elif cmd == "VOICE":
            self.out.put("OK\n")
        elif cmd == "SAY":
            import base64
            self.out.put("WAV " + base64.b64encode(b"RIFF....WAVEfmt ").decode() + "\n")

    def flush(self):
        pass

    def poll(self):
        return None

    def kill(self):
        self.out.put(None)


def test_windows_voice_handshake_survives_bom_and_picks_male_czech(tmp_path, monkeypatch):
    import time

    from race_engineer import tts
    monkeypatch.setattr(tts.subprocess, "Popen", FakePowerShell)
    voice = tts.WindowsVoice(tmp_path)
    for _ in range(100):
        if voice.available or "není" in voice.error:
            break
        time.sleep(0.02)
    assert voice.available, voice.error
    assert voice.voice == "Microsoft Jakub"  # male Czech voice preferred over the female one
    assert voice.synth("Rádio ček").startswith(b"RIFF")
    assert (tmp_path / "tts_windows.ps1").read_text("utf-8-sig").count("UTF8Encoding $false") == 1
