// Race view as a real F1 steering wheel: shift lights, flag LEDs, the LCD a driver reads at 300 km/h,
// buttons that talk to the engineer and rotary switches showing the car's actual settings.
import { clamp, esc, fmtClock, fmtGap, fmtLap, fmtSector, paintPrediction, tempColor, wearColor } from "../util.js";
import * as radioMod from "../radio.js";

const WHEELS = [["FL", 2], ["FR", 3], ["RL", 0], ["RR", 1]];  // LCD order -> index in game arrays (RL, RR, FL, FR)
// Grip buttons: label on the cap, engineer question, cap colour (real wheels colour-code their buttons)
const LEFT = [["RADIO", "radio_check", "white"], ["GAP", "gaps", "yellow"], ["TYRE", "tyres", "blue"], ["FUEL", "fuel", "orange"]];
const RIGHT = [["STRAT", "strategy", "yellow"], ["WX", "weather", "blue"], ["DMG", "damage", "red"], ["PACE", "pace", "white"]];
const ERS = { None: "OFF", Medium: "MED", Hotlap: "HOT", Overtake: "OT" };
const MIX = { Lean: "LEAN", Standard: "STD", Rich: "RICH", Max: "MAX" };

let el = {}, store = null, latest = null, alertTimer = 0, lastRadio = null;

/** Three-letter code like on the timing screens: HAM, VER, LEC. */
const tla = (name) => (name || "---").replace(/[^A-Za-zÀ-ž]/g, "").slice(0, 3).toUpperCase();

function button([label, query, cap]) {
  return `<button class="w-btn cap-${cap}" data-q="${query}" aria-label="Zeptej se inženýra: ${label}"><span>${label}</span></button>`;
}

function knob(id, label) {
  return `<div class="w-knob" id="w-k${id}"><div class="w-dial"><i class="w-pointer"></i></div>
    <b class="w-kval">–</b><span class="w-klabel">${label}</span></div>`;
}

function mount(host, s) {
  store = s;
  host.innerHTML = `
  <div class="wheel" id="w-wheel">
    <div class="w-top">
      <div class="w-flags" id="w-flagl"><i></i><i></i><i></i></div>
      <div class="w-leds" id="w-leds">${"<i></i>".repeat(15)}</div>
      <div class="w-flags" id="w-flagr"><i></i><i></i><i></i></div>
    </div>
    <div class="w-grip w-left">${LEFT.map(button).join("")}
      <div class="w-btn w-state" id="w-drs"><span>DRS</span></div></div>
    <div class="w-lcd" id="w-lcd">
      <div class="l-status" id="w-status"><span id="w-session"></span><span id="w-flagtext"></span><span id="w-clock"></span></div>
      <div class="l-left">
        <div class="l-pos"><span class="l-lab">POS</span><b id="w-pos">–</b></div>
        <div class="l-lap"><span class="l-lab" id="w-laplab">LAP</span><b id="w-lap">–</b></div>
        <div class="l-gap" id="w-ahead"></div>
        <div class="l-gap" id="w-behind"></div>
      </div>
      <div class="l-center">
        <div class="l-gear"><b id="w-gear">N</b><em id="w-sug"></em></div>
        <div class="l-speed"><b id="w-spd">0</b><span class="l-lab">KM/H</span></div>
        <div class="l-delta"><div class="l-bar"><i id="w-dbar"></i><s></s></div><b id="w-delta">—</b></div>
        <div class="l-time" id="w-time">–:––.–</div>
      </div>
      <div class="l-right">
        <div class="l-pred"><div class="l-row"><span class="l-lab">ODHAD</span><b id="w-pred">–</b></div>
          <div class="l-sub" id="w-predvs"></div></div>
        <div class="l-row"><span class="l-lab">LAST</span><b id="w-last">–</b></div>
        <div class="l-row"><span class="l-lab">BEST</span><b id="w-best">–</b></div>
        <div class="l-sectors" id="w-sectors"><i>S1</i><i>S2</i><i>S3</i></div>
        <div class="l-row l-plan"><span class="l-lab" id="w-planlab">PLAN</span><b id="w-plan">–</b></div>
        <div class="l-sub" id="w-plansub"></div>
      </div>
      <div class="l-band">
        <div class="l-tyres" id="w-tyres">${WHEELS.map(([n]) => `<div data-w="${n}"><b>–</b><i>–</i></div>`).join("")}
          <span class="l-cmp" id="w-cmp"></span></div>
        <div class="l-cell"><span class="l-lab">ERS <em id="w-ersmode"></em></span><b id="w-ers">–</b>
          <div class="l-soc"><i id="w-soc"></i></div></div>
        <div class="l-cell"><span class="l-lab">FUEL</span><b id="w-fuel">–</b><span class="l-sub">kola navíc</span></div>
        <div class="l-cell"><span class="l-lab">BBAL</span><b id="w-bbal">–</b><span class="l-sub" id="w-btemp"></span></div>
      </div>
      <div class="l-msg" id="w-msg"><span class="l-lab">RÁDIO</span> <span id="w-msgtext">Inženýr je na příjmu.</span></div>
      <div class="l-alert" id="w-alert" hidden></div>
    </div>
    <div class="w-grip w-right">${RIGHT.map(button).join("")}
      <div class="w-btn w-state" id="w-ot"><span>OT</span></div></div>
    <div class="w-knobs">${knob("bbal", "BBAL")}${knob("ers", "ERS")}${knob("mix", "MIX")}
      <div class="w-limiter" id="w-limiter"><span>PIT</span></div>
      ${knob("diff", "DIFF")}${knob("tc", "TC")}${knob("abs", "ABS")}</div>
  </div>`;
  el = {};
  for (const node of host.querySelectorAll("[id]")) el[node.id.slice(2)] = node;
  el.ledList = [...el.leds.children];
  el.flagLeds = [...el.flagl.children, ...el.flagr.children];
  el.sectorList = [...el.sectors.children];
  el.tyreList = WHEELS.map(([n, idx]) => {
    const node = host.querySelector(`[data-w="${n}"]`);
    return { idx, node, temp: node.querySelector("b"), wear: node.querySelector("i") };
  });
  el.knob = (id) => host.querySelector(`#w-k${id}`);
  host.querySelector(".wheel").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-q]");
    if (!btn) return;
    radioMod.unlock();
    store.send({ t: "query", q: btn.dataset.q });
    btn.classList.add("pressed");
    setTimeout(() => btn.classList.remove("pressed"), 180);
  });
  if (lastRadio) radio(lastRadio);
  document.addEventListener("radio", onRadio);
}

function hide() { document.removeEventListener("radio", onRadio); clearTimeout(alertTimer); }
const onRadio = (e) => radio(e.detail);

function radio(msg) {
  lastRadio = msg;
  if (!el.msg?.isConnected) return;
  el.msgtext.textContent = msg.text;
  el.msg.className = `l-msg p${msg.prio}`;
  // A box call takes over the whole LCD, like the "BOX" page on a real wheel
  if (msg.prio === 1 && ["box", "sc_box", "red", "sc_deploy", "vsc_deploy"].includes(msg.key) && !msg.replay) {
    const text = { box: "BOX BOX", sc_box: "BOX BOX", red: "RED FLAG", sc_deploy: "SAFETY CAR", vsc_deploy: "VSC" }[msg.key];
    const sub = msg.key.includes("box") ? (latest?.strategy?.nextCompound?.short || "") : "";
    el.alert.className = `l-alert a-${msg.key}`;
    el.alert.innerHTML = `<b>${text}</b>${sub ? `<span>${esc(sub)}</span>` : ""}`;
    el.alert.hidden = false;
    clearTimeout(alertTimer);
    alertTimer = setTimeout(() => { el.alert.hidden = true; }, 6000);
  }
}

function setKnob(id, value, fraction) {
  const node = el.knob(id);
  if (!node) return;
  node.querySelector(".w-kval").textContent = value;
  // 270° sweep from -135° (min) to +135° (max), like a real rotary
  node.querySelector(".w-pointer").style.transform = `rotate(${-135 + 270 * clamp(fraction, 0, 1)}deg)`;
}

// ---------------------------------------------------------------- 20 Hz

function fast(f) {
  // Shift lights: 5 green, 5 red, 5 blue; flashing on the limiter
  const lit = Math.round((f.rev / 100) * 15);
  el.ledList.forEach((led, i) => { led.className = i < lit ? (i < 5 ? "g" : i < 10 ? "r" : "b") : ""; });
  el.wheel.classList.toggle("limiter", Boolean(f.pitLim));
  el.wheel.classList.toggle("redline", f.rev >= 97 && !f.pitLim);
  el.limiter.classList.toggle("on", Boolean(f.pitLim));

  el.gear.textContent = f.gear === 0 ? "N" : f.gear < 0 ? "R" : f.gear;
  el.sug.textContent = f.sugGear > 0 && f.sugGear !== f.gear ? (f.sugGear > f.gear ? `▲${f.sugGear}` : `▼${f.sugGear}`) : "";
  el.spd.textContent = f.spd;
  el.time.textContent = fmtLap(f.lapMs).slice(0, -2);
  el.time.classList.toggle("invalid", Boolean(f.invalid));
  paintPrediction(f, latest, el.pred, el.predvs);

  // Delta bar: centre = reference lap, left/green = gaining, right/red = losing (full scale ±1 s)
  if (f.delta === null) {
    el.delta.textContent = "—"; el.delta.className = ""; el.dbar.style.width = "0";
  } else {
    const d = f.delta / 1000, w = clamp(Math.abs(d), 0, 1) * 50;
    el.delta.textContent = fmtGap(f.delta).replace(/(\.\d\d)\d$/, "$1");
    el.delta.className = d <= 0 ? "good" : "bad";
    el.dbar.className = d <= 0 ? "good" : "bad";
    el.dbar.style.width = `${w}%`;
    el.dbar.style.left = d <= 0 ? `${50 - w}%` : "50%";
  }

  const p = latest?.player, purple = latest?.purple || [];
  el.sectorList.forEach((box, i) => {
    const t = i < 2 ? f.cs[i] : 0;
    let cls = "";
    if (i < f.sector && t) cls = t <= (purple[i] || 0) ? "sb" : t <= (p?.bestSectors[i] || Infinity) ? "pb" : "slow";
    else if (i === f.sector) cls = "live";
    box.className = cls;
    box.textContent = i < f.sector && t ? fmtSector(t) : `S${i + 1}`;
  });

  for (const t of el.tyreList) {
    const temp = f.tI[t.idx], wear = f.wear[t.idx];
    t.temp.textContent = temp;
    t.node.style.setProperty("--tc", tempColor(temp));
    t.wear.textContent = `${wear.toFixed(0)}%`;
    t.wear.style.color = wearColor(wear);
  }
  el.ers.textContent = `${f.ers.toFixed(0)}%`;
  el.ersmode.textContent = ERS[f.ersMode] || f.ersMode;
  el.soc.style.width = `${clamp(f.ers, 0, 100)}%`;
  el.soc.className = f.ers < 15 ? "low" : "";
  el.fuel.textContent = `${f.fuelLaps >= 0 ? "+" : "−"}${Math.abs(f.fuelLaps).toFixed(1)}`;
  el.fuel.className = f.fuelLaps < -0.2 ? "bad" : f.fuelLaps < 0.1 ? "warn" : "good";
  el.bbal.textContent = `${f.bias.toFixed ? f.bias.toFixed(1) : f.bias}`;
  el.btemp.textContent = `brzdy ${Math.max(...f.bT)}°`;

  // Lit buttons: DRS (2025) or active aero (2026) on the left grip, overtake on the right
  if (f.aero) {
    el.drs.querySelector("span").textContent = "AERO";
    el.drs.className = `w-btn w-state ${f.aero.mode ? "lit-green" : ""}`;
    el.ot.className = `w-btn w-state ${f.aero.otActive ? "lit-blue" : f.aero.otAvail ? "lit-amber" : ""}`;
  } else {
    el.drs.querySelector("span").textContent = "DRS";
    el.drs.className = `w-btn w-state ${f.drs ? "lit-green" : f.drsOk ? "lit-amber" : ""}`;
    el.ot.className = `w-btn w-state ${f.ersMode === "Overtake" ? "lit-blue" : ""}`;
  }

  // Rotaries show the real values the car is running
  setKnob("bbal", `${f.bias}`, (f.bias - 50) / 20);
  setKnob("ers", ERS[f.ersMode] || "–", ["None", "Medium", "Hotlap", "Overtake"].indexOf(f.ersMode) / 3);
  setKnob("mix", MIX[f.fuelMix] || "–", ["Lean", "Standard", "Rich", "Max"].indexOf(f.fuelMix) / 3);
  setKnob("diff", f.diff ? `${f.diff}%` : "–", f.diff ? (f.diff - 10) / 90 : 0);
  setKnob("tc", ["OFF", "MED", "FULL"][f.tc] ?? "–", f.tc / 2);
  setKnob("abs", f.abs ? "ON" : "OFF", f.abs ? 1 : 0);
}

// ---------------------------------------------------------------- 4 Hz

function gapRow(gap, dir, race) {
  if (!gap) return `<span class="l-arrow">${dir}</span><span class="l-tla dim">---</span><b class="dim">–</b>`;
  const close = race && gap.ms < 1000;
  return `<span class="l-arrow">${dir}</span><span class="l-tla">${esc(tla(gap.name))}</span>
    <b class="${close ? "good" : ""}">${fmtGap(gap.ms, false).replace(/(\.\d)\d\d$/, "$1")}</b>`;
}

function slow(s) {
  latest = s;
  const { player: p, session, strategy: st } = s;
  el.pos.textContent = `P${p.pos}`;
  if (session.isRace) {
    el.laplab.textContent = "LAP";
    el.lap.textContent = `${Math.min(p.lap, session.totalLaps)}/${session.totalLaps}`;
  } else {
    el.laplab.textContent = "ČAS";
    el.lap.textContent = fmtClock(session.timeLeft);
  }
  el.ahead.innerHTML = gapRow(p.gaps.ahead, "▲", session.isRace);
  el.behind.innerHTML = gapRow(p.gaps.behind, "▼", session.isRace);
  el.last.textContent = fmtLap(p.last);
  el.best.textContent = fmtLap(p.best);
  el.cmp.textContent = `${p.cmp} · ${p.tyreAge} kol`;
  el.cmp.style.color = p.cmpColor;
  el.session.textContent = `${session.typeName} · ${session.track}`;
  el.clock.textContent = session.isRace ? `start P${p.grid}` : fmtClock(session.timeLeft);

  // Flags: status strip colour + flag LEDs on both sides, as marshal lights on a real wheel
  const flag = session.sc === "SC" ? ["y", "SAFETY CAR"] : session.sc === "VSC" ? ["y", "VSC"]
    : p.flag === 3 ? ["y", "ŽLUTÁ"] : p.flag === 2 ? ["b", "MODRÁ"] : p.flag === 1 ? ["g", "ZELENÁ"] : null;
  el.status.className = `l-status ${flag ? `f-${flag[0]}` : ""}`;
  el.flagtext.textContent = flag ? flag[1] : "";
  el.flagLeds.forEach((led) => { led.className = flag ? flag[0] : ""; });

  if (session.isRace) {
    el.planlab.textContent = "PLAN";
    el.plan.innerHTML = st.pitNeeded && st.pitLap
      ? `BOX L${st.pitLap} <span style="color:${esc(st.nextCompound?.color || "#fff")}">${esc(st.nextCompound?.short || "")}</span>`
      : "DO CÍLE";
    const r = st.rejoin, best = st.sim?.best;
    el.plansub.textContent = [best ? `cíl ~P${best.finishPos}` : "", r && st.pitNeeded ? `box teď P${r.pos}` : ""]
      .filter(Boolean).join(" · ");
  } else {
    const leader = s.cars[0];
    el.planlab.textContent = "NA P1";
    el.plan.textContent = p.pos === 1 ? "NEJRYCHLEJŠÍ" : leader?.best && p.best ? fmtGap(p.best - leader.best) : "–";
    el.plansub.textContent = leader && p.pos !== 1 ? tla(leader.name) : "";
  }
}

export default {
  id: "focus", title: "Závod", mount, hide, fast, slow, wide: true,
  icon: '<circle cx="12" cy="12" r="9"/><path d="M3.5 10h17M12 14v7M8.5 10l-1-4M15.5 10l1-4"/>',
};
