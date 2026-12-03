"""Text-to-speech on the PC, so the iPad can play a male Czech voice through a radio filter.

iPadOS only ships a female Czech voice (Zuzana). Windows has a male one
("Microsoft Jakub", installed with the Czech speech pack), reachable through
the WinRT speech API. We drive it from one long-running Windows PowerShell
process: Python writes a command per line, PowerShell answers with the WAV
as base64 on one line. Text goes over as base64 too, so nothing the game
sends (driver names) can ever be interpreted as PowerShell code.

On other systems, or if Windows refuses (no Czech voice, PowerShell locked
down), `available` stays False and the iPad falls back to its own voice.
"""
from __future__ import annotations

import base64
import json
import logging
import queue
import subprocess
import sys
import threading
from pathlib import Path

log = logging.getLogger("race_engineer")

_TIMEOUT_S = 15.0

# Windows PowerShell 5.1 (powershell.exe) can project WinRT types; PowerShell 7 cannot.
_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
# UTF-8 *without* BOM: a BOM in front of the first line would break the READY handshake
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
  $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
} catch {
  [Console]::Out.WriteLine('FAIL ' + $ExecutionContext.SessionState.LanguageMode + ' ' + $_.Exception.Message)
  exit 1
}
function Await($op, [Type]$type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $task.Wait(-1)
  $task.Result
}
function Dec($s) { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }
[Console]::Out.WriteLine('READY')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  try {
    $parts = $line.Split(' ')
    if ($parts[0] -eq 'VOICES') {
      $list = @([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | ForEach-Object {
        @{ name = $_.DisplayName; lang = $_.Language; gender = $_.Gender.ToString() } })
      [Console]::Out.WriteLine('JSON ' + (ConvertTo-Json -Compress -InputObject $list))
    } elseif ($parts[0] -eq 'VOICE') {
      $name = Dec $parts[1]
      $v = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices |
        Where-Object { $_.DisplayName -eq $name } | Select-Object -First 1
      if ($v) { $synth.Voice = $v; [Console]::Out.WriteLine('OK') } else { [Console]::Out.WriteLine('ERR unknown voice') }
    } elseif ($parts[0] -eq 'SAY') {
      $inv = [Globalization.CultureInfo]::InvariantCulture
      try {
        $synth.Options.SpeakingRate = [double]::Parse($parts[1], $inv)
        $synth.Options.AudioPitch = [double]::Parse($parts[2], $inv)
      } catch { }
      $stream = Await ($synth.SynthesizeTextToStreamAsync((Dec $parts[3]))) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
      $size = [uint32]$stream.Size
      $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
      $null = Await ($reader.LoadAsync($size)) ([uint32])
      $bytes = New-Object byte[] $size
      $reader.ReadBytes($bytes)
      [Console]::Out.WriteLine('WAV ' + [Convert]::ToBase64String($bytes))
    } else {
      [Console]::Out.WriteLine('ERR unknown command')
    }
  } catch {
    [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace("`n", ' '))
  }
}
"""


def _b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


class Voice:
    """No PC voice: the iPad speaks with its own voice."""

    available = False
    error = "Hlas z PC je dostupný jen na Windows."
    voice = ""
    voices: list[dict] = []
    rate, pitch = 1.1, 1.0

    def synth(self, text: str) -> bytes | None:
        return None

    def set_voice(self, name: str) -> bool:
        return False

    def status(self) -> dict:
        return {"available": self.available, "error": "" if self.available else self.error,
                "voice": self.voice, "voices": self.voices, "rate": self.rate, "pitch": self.pitch}


class WindowsVoice(Voice):
    def __init__(self, workdir: Path):
        self.error = "Hlas z PC se spouští…"
        self._workdir = workdir
        self._lines: queue.Queue[str | None] = queue.Queue()
        self._lock = threading.Lock()
        self._proc: subprocess.Popen | None = None
        threading.Thread(target=self._start, daemon=True, name="tts-start").start()

    def _start(self) -> None:
        try:
            self._workdir.mkdir(parents=True, exist_ok=True)
            script = self._workdir / "tts_windows.ps1"
            script.write_text(_SCRIPT, encoding="utf-8-sig")  # BOM: Windows PowerShell then reads it as UTF-8
            self._proc = subprocess.Popen(
                ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                 "-File", str(script)],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8-sig", bufsize=1, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            threading.Thread(target=self._pump, daemon=True, name="tts-read").start()
            first = self._lines.get(timeout=30)
            if first != "READY":
                raise RuntimeError(first or "PowerShell skončil")
            self.voices = [v for v in self._ask_json("VOICES") if isinstance(v, dict)]
            czech = [v for v in self.voices if str(v.get("lang", "")).lower().startswith("cs")]
            if not czech:
                raise RuntimeError("Ve Windows není nainstalovaný český hlas")
            male = [v for v in czech if v.get("gender") == "Male"]
            if not self.set_voice((male or czech)[0]["name"]):
                raise RuntimeError("Hlas nejde vybrat")
            self.available, self.error = True, ""
            log.info("Hlas inženýra z PC: %s", self.voice)
            print(f"  Hlas:        {self.voice} (z PC)", flush=True)
        except Exception as exc:  # anything here just means: no PC voice
            self.available = False
            self.error = f"Hlas z PC není k dispozici: {exc}"
            log.warning(self.error)
            print(f"  Hlas:        mluví iPad – {self.error}", flush=True)
            self.close()

    def _pump(self) -> None:
        assert self._proc and self._proc.stdout
        for line in self._proc.stdout:
            self._lines.put(line.rstrip("\r\n").lstrip("\ufeff"))
        self._lines.put(None)

    def _ask(self, command: str) -> str:
        with self._lock:
            if not self._proc or self._proc.poll() is not None:
                raise RuntimeError("PowerShell neběží")
            assert self._proc.stdin
            self._proc.stdin.write(command + "\n")
            self._proc.stdin.flush()
            answer = self._lines.get(timeout=_TIMEOUT_S)
        if answer is None:
            raise RuntimeError("PowerShell skončil")
        if answer.startswith("FAIL") or answer.startswith("ERR"):
            raise RuntimeError(answer)
        return answer

    def _ask_json(self, command: str) -> list:
        answer = self._ask(command)
        data = json.loads(answer[5:]) if answer.startswith("JSON ") else []
        return data if isinstance(data, list) else [data]

    def set_voice(self, name: str) -> bool:
        if not any(v.get("name") == name for v in self.voices):
            return False
        try:
            self._ask(f"VOICE {_b64(name)}")
        except Exception as exc:
            log.warning("Hlas nejde nastavit: %s", exc)
            return False
        self.voice = name
        return True

    def synth(self, text: str) -> bytes | None:
        if not self.available:
            return None
        try:
            answer = self._ask(f"SAY {self.rate:.2f} {self.pitch:.2f} {_b64(text)}")
            return base64.b64decode(answer[4:]) if answer.startswith("WAV ") else None
        except Exception as exc:
            log.warning("Hlas z PC selhal: %s", exc)
            return None

    def close(self) -> None:
        if self._proc and self._proc.poll() is None:
            self._proc.kill()


def create(workdir: Path, enabled: bool = True) -> Voice:
    if enabled and sys.platform == "win32":
        return WindowsVoice(workdir)
    return Voice()
