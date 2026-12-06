// Team radio: message feed + voice.
// Voice comes from the PC (male Czech Windows voice, played as audio through a radio filter)
// or, as a fallback, from the iPad's own speech engine.
import { $, esc, prefs } from "./util.js";

const CATEGORY = {
  info: "Info", lap: "Kolo", gap: "Souboj", car: "Vůz", damage: "Poškození", strategy: "Strategie",
  flag: "Vlajky", weather: "Počasí", penalty: "Komisaři", reply: "Odpověď",
};
const QUESTIONS = [
  ["gaps", "Odstupy"], ["tyres", "Pneumatiky"], ["fuel", "Palivo"], ["strategy", "Strategie"],
  ["weather", "Počasí"], ["damage", "Poškození"], ["pace", "Tempo"], ["repeat", "Zopakuj"],
];

const synth = window.speechSynthesis;
const state = {
  enabled: prefs.get("voice", true), rate: prefs.get("rate", 1.05), volume: prefs.get("volume", 1),
  voiceName: prefs.get("voiceName", ""), beep: prefs.get("beep", true),
  source: prefs.get("source", "pc"),      // "pc" = Windows voice played as audio, "ipad" = iPad speech engine
  fx: prefs.get("fx", true),               // team-radio filter on PC audio
  pitch: prefs.get("pitch", 0.85),         // iPad voice: lower = deeper
  server: { available: false, voices: [], voice: "", error: "" },
  queue: [], speaking: false, audio: null, seen: new Set(), noise: null, utter: null,
  // what actually happened, shown in Settings -> Diagnostika zvuku
  diag: { played: 0, pc: 0, ipad: 0, lastPath: "", lastError: "", lastText: "" },
};

function diagError(where, err) {
  state.diag.lastError = `${where}: ${err?.message || err}`;
  document.dispatchEvent(new Event("audiodiag"));
}

/** Resolve after `ms` even if the wrapped promise never settles (iOS can drop audio callbacks). */
function within(promise, ms, what) {
  return Promise.race([promise, new Promise((_, fail) => setTimeout(() => fail(new Error(`${what}: vypršel čas`)), ms))]);
}

export function voices() {
  return synth ? synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith("cs")) : [];
}
function pickVoice() {
  const list = voices();
  return list.find((v) => v.name === state.voiceName) || list[0] || null;
}

/** Must run inside a tap handler: iOS only allows audio after a user gesture. */
export function unlock() {
  try {
    // Safari 17+: play even when the device is in silent mode, like a media app
    if (navigator.audioSession) navigator.audioSession.type = "playback";
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx && !state.audio) state.audio = new Ctx();
    state.audio?.resume();
    if (synth) synth.speak(new SpeechSynthesisUtterance(" "));
  } catch (err) { diagError("odemčení zvuku", err); }
}

/** iOS suspends ("interrupted") the audio context after a lock screen or app switch; any tap can wake it. */
function wake() {
  const ctx = state.audio;
  if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
}
document.addEventListener("touchend", wake, { passive: true });
document.addEventListener("click", wake);

// ---------------------------------------------------------------- radio sound

function noiseBuffer(ctx) {
  if (!state.noise) {
    const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    state.noise = buf;
  }
  return state.noise;
}

/** Short burst of band-limited static, like the squelch when a radio channel opens or closes. */
function squelch(ctx, at, length, level) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  const band = ctx.createBiquadFilter();
  band.type = "bandpass"; band.frequency.value = 2200; band.Q.value = 0.8;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(level * state.volume, at + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  src.connect(band).connect(gain).connect(ctx.destination);
  src.start(at, Math.random() * 0.5, length + 0.05);
}

function distortionCurve(amount) {
  const n = 1024, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return curve;
}

/** Plays decoded speech, optionally through a team-radio chain (band-pass, grit, compression, static). */
function playBuffer(buffer) {
  const ctx = state.audio;
  return new Promise((resolve) => {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const out = ctx.createGain();
    out.gain.value = state.volume;
    let head = src;
    const start = ctx.currentTime + (state.fx ? 0.16 : 0.02);
    if (state.fx) {
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 380; hp.Q.value = 0.7;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 3300; lp.Q.value = 0.9;
      const presence = ctx.createBiquadFilter(); presence.type = "peaking"; presence.frequency.value = 1900;
      presence.gain.value = 7; presence.Q.value = 1.1;
      const grit = ctx.createWaveShaper(); grit.curve = distortionCurve(6); grit.oversample = "2x";
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -24; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.15;
      head.connect(hp).connect(presence).connect(grit).connect(lp).connect(comp);
      head = comp;
      // Quiet static bed under the voice, then the squelch tails
      const bed = ctx.createBufferSource(); bed.buffer = noiseBuffer(ctx); bed.loop = true;
      const bedFilter = ctx.createBiquadFilter(); bedFilter.type = "bandpass"; bedFilter.frequency.value = 2000;
      const bedGain = ctx.createGain(); bedGain.gain.value = 0.012 * state.volume;
      bed.connect(bedFilter).connect(bedGain).connect(ctx.destination);
      bed.start(start); bed.stop(start + buffer.duration);
      squelch(ctx, ctx.currentTime, 0.14, 0.22);
      squelch(ctx, start + buffer.duration, 0.2, 0.3);
    } else if (state.beep) {
      beep();
    }
    head.connect(out).connect(ctx.destination);
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    src.onended = () => setTimeout(finish, state.fx ? 250 : 50);
    // If the context gets suspended mid-call, onended never fires: never block the queue for longer than the audio
    setTimeout(finish, (buffer.duration + 1.5) * 1000);
    src.start(start);
  });
}

function beep() {
  const ctx = state.audio;
  if (!state.beep || !ctx || ctx.state !== "running") return;
  const osc = ctx.createOscillator(), gain = ctx.createGain(), t = ctx.currentTime;
  osc.type = "sine"; osc.frequency.value = 1320;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.12 * state.volume, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t); osc.stop(t + 0.18);
}

async function playServerAudio(msg) {
  const response = await within(fetch(msg.audio), 5000, "stažení zvuku");
  if (!response.ok) throw new Error(`audio ${response.status}`);
  const data = await response.arrayBuffer();
  // Older Safari only has the callback form of decodeAudioData
  const buffer = await within(new Promise((ok, fail) => state.audio.decodeAudioData(data, ok, fail)), 5000, "dekódování");
  await playBuffer(buffer);
  state.diag.pc++;
}

function speakWithIpad(msg) {
  return new Promise((resolve) => {
    if (!synth) { resolve(); return; }
    if (synth.speaking || synth.pending) synth.cancel();  // iOS sometimes gets stuck "speaking" forever
    const utter = new SpeechSynthesisUtterance(msg.say || msg.text);
    state.utter = utter;  // keep a reference: Safari drops callbacks of garbage-collected utterances
    const voice = pickVoice();
    if (voice) utter.voice = voice;
    utter.lang = voice ? voice.lang : "cs-CZ";
    utter.rate = state.rate; utter.volume = state.volume; utter.pitch = state.pitch;
    // Safari sometimes never fires onend; the guard keeps the queue moving.
    const guard = setTimeout(resolve, 3000 + (msg.text.length * 110) / state.rate);
    utter.onend = () => { clearTimeout(guard); state.diag.ipad++; resolve(); };
    utter.onerror = (e) => { clearTimeout(guard); diagError("hlas iPadu", e.error || "chyba"); resolve(); };
    beep();
    setTimeout(() => synth.speak(utter), state.beep ? 170 : 0);
  });
}

async function next() {
  if (state.speaking || !state.queue.length) return;
  const msg = state.queue.shift();
  const node = document.getElementById(`msg-${msg.id}`);
  state.speaking = true;
  node?.classList.add("speaking");
  state.diag.lastText = msg.text;
  try {
    if (state.audio && state.audio.state !== "running") {
      await within(state.audio.resume(), 400, "probuzení zvuku").catch(() => {});
    }
    const ctxReady = state.audio && state.audio.state === "running";
    if (state.source === "pc" && msg.audio && ctxReady) {
      state.diag.lastPath = "PC hlas";
      await playServerAudio(msg);
    } else {
      state.diag.lastPath = state.source === "pc"
        ? (msg.audio ? "iPad (zvuk iPadu je uspaný – klepni na obrazovku)" : "iPad (PC hlas nedorazil)") : "iPad";
      await speakWithIpad(msg);
    }
  } catch (err) {
    diagError("PC hlas", err);
    await speakWithIpad(msg);  // audio failed to load or decode: still say it
  }
  state.diag.played++;
  document.dispatchEvent(new Event("audiodiag"));
  state.speaking = false;
  node?.classList.remove("speaking");
  next();
}

function speak(msg) {
  if (!state.enabled) return;
  if (msg.prio === 1) {
    // Critical call: drop chatter that has not been spoken yet and go first.
    state.queue = state.queue.filter((m) => m.prio === 1);
    state.queue.push(msg);
  } else {
    state.queue.push(msg);
    if (state.queue.length > 4) state.queue.splice(0, state.queue.length - 4);
  }
  next();
}

// ---------------------------------------------------------------- feed

function render(msg, fresh) {
  const feed = $("#radio-feed");
  const node = document.createElement("div");
  node.id = `msg-${msg.id}`;
  node.className = `msg p${msg.prio} c-${msg.cat}${fresh ? " new" : ""}`;
  node.innerHTML = `<div class="meta"><span>${esc(CATEGORY[msg.cat] || msg.cat)}${msg.lap ? ` · kolo ${msg.lap}` : ""}</span>
    <span>${esc(msg.time)}</span></div>${esc(msg.text)}`;
  feed.prepend(node);
  while (feed.children.length > 80) feed.lastChild.remove();
}

export function onMessage(msg, fresh = true) {
  const repeated = state.seen.has(msg.id);
  if (!repeated) { state.seen.add(msg.id); render(msg, fresh); }
  // replay = history after a reconnect: show it, but do not raise alerts for old calls
  document.dispatchEvent(new CustomEvent("radio", { detail: fresh ? msg : { ...msg, replay: true } }));  // e.g. the race view shows the latest call
  if (fresh) speak(msg);
}

/** Called on every (re)connect: the server is the source of truth, and its ids restart with it. */
export function setHistory(list) {
  state.seen.clear();
  $("#radio-feed").innerHTML = "";
  for (const msg of list) onMessage(msg, false);
}

export function setServerTts(status) {
  state.server = status || state.server;
  document.dispatchEvent(new Event("voices"));
}

export function setup(ask) {
  const box = $("#radio-ask");
  box.innerHTML = QUESTIONS.map(([q, label]) => `<button class="btn" data-q="${q}">${label}</button>`).join("");
  box.addEventListener("click", (e) => {
    const q = e.target.closest("[data-q]")?.dataset.q;
    if (q) { unlock(); ask(q); }
  });
  const mute = $("#radio-mute");
  mute.addEventListener("click", () => configure({ enabled: !state.enabled }));
  configure({});
  if (synth) synth.onvoiceschanged = () => document.dispatchEvent(new Event("voices"));
}

export function configure(patch) {
  Object.assign(state, patch);
  if ("enabled" in patch && !state.enabled) {
    state.queue = [];
    synth?.cancel();
  }
  for (const key of ["enabled", "rate", "volume", "voiceName", "beep", "source", "fx", "pitch"]) {
    if (key in patch) prefs.set(key === "enabled" ? "voice" : key, state[key]);
  }
  const mute = $("#radio-mute");
  if (mute) mute.textContent = state.enabled ? "🔊" : "🔇";
}
export const settings = () => ({ ...state, supported: Boolean(synth), ctxState: state.audio?.state || "nevytvořený" });

/** Settings -> test buttons. Must be called from a tap. */
export function testTone() {
  unlock();
  const ctx = state.audio;
  if (!ctx) { diagError("test tónu", "Web Audio není k dispozici"); return; }
  const prevBeep = state.beep;
  state.beep = true;
  ctx.resume().then(() => { beep(); state.beep = prevBeep; document.dispatchEvent(new Event("audiodiag")); })
    .catch((err) => diagError("test tónu", err));
}
export function testIpadVoice() {
  unlock();
  speakWithIpad({ text: "Rádio ček. Slyšíš mě?", say: "Rádio ček. Slyšíš mě?" });
}
