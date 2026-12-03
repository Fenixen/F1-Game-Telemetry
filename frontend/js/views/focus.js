// Race view: everything that matters while driving, filling the whole iPad screen.
// Sizes follow each card (CSS container units), so numbers grow into the space instead of leaving black gaps.
import { $, clamp, drawTrack, esc, fmtClock, fmtGap, fmtLap, fmtSector, tempColor, wearColor } from "../util.js";

const WHEELS = [["PL", 2], ["PP", 3], ["ZL", 0], ["ZP", 1]];  // screen order -> index in game arrays
let el = {}, gapMemory = { lap: 0, map: {} }, lastRadio = null, latest = null, outline = null, raf = 0;

function mount(host, store) {
  host.innerHTML = `
  <div class="focus">
    <div class="f-flag" id="f-flag" hidden></div>
    <section class="f-card f-pos">
      <div class="f-label" id="f-poslabel">Pozice</div>
      <div class="f-pos-row"><div class="f-huge" id="f-pos">P–</div><div class="f-posmeta" id="f-posmeta"></div></div>
      <div class="f-times">
        <div><span class="f-label">Poslední</span><b id="f-last">–</b></div>
        <div><span class="f-label">Nejlepší</span><b id="f-best">–</b></div>
      </div>
    </section>
    <section class="f-card f-delta">
      <div class="f-label">Delta na nejlepší kolo</div>
      <div class="f-huge" id="f-delta">—</div>
      <div class="f-cur"><b id="f-cur">–:––.–</b> <span class="f-dim" id="f-invalid"></span></div>
      <div class="f-sectors" id="f-sectors"><i></i><i></i><i></i></div>
    </section>
    <section class="f-card f-map"><canvas id="f-map"></canvas></section>
    <section class="f-card f-ladder"><div class="f-label">Kolem tebe</div><div class="f-rows" id="f-ladder"></div></section>
    <section class="f-card f-car">
      <div class="f-tyres">${WHEELS.map(([n]) => `<div class="f-tyre" data-w="${n}"><span>${n}</span><b>–</b><i>–</i></div>`).join("")}</div>
      <div class="f-energy">
        <div class="f-meter"><div class="f-label">Palivo</div><b id="f-fuel">–</b></div>
        <div class="f-meter"><div class="f-label">Baterie <span id="f-ersmode" class="f-dim"></span></div><b id="f-ers">–</b>
          <div class="f-bar"><i id="f-ersbar"></i></div></div>
        <div class="f-pills" id="f-pills"></div>
      </div>
    </section>
    <section class="f-card f-strat">
      <div class="f-label" id="f-stratlabel">Strategie</div>
      <div class="f-plan" id="f-plan">—</div>
      <div class="f-stratinfo" id="f-stratinfo"></div>
    </section>
    <section class="f-card f-radio" id="f-radio"><span class="f-dim">Rádio zatím mlčí.</span></section>
  </div>`;
  el = {};
  for (const node of host.querySelectorAll("[id]")) el[node.id.slice(2)] = node;
  el.wheels = WHEELS.map(([n, idx]) => {
    const node = host.querySelector(`[data-w="${n}"]`);
    return { idx, node, temp: $("b", node), wear: $("i", node) };
  });
  el.sectorBars = [...el.sectors.children];
  outline = store.outline;
  if (lastRadio) radio(lastRadio);
  document.addEventListener("radio", onRadio);
  const loop = () => { drawMap(); raf = requestAnimationFrame(loop); };
  raf = requestAnimationFrame(loop);
}

function hide() { document.removeEventListener("radio", onRadio); cancelAnimationFrame(raf); }
const onRadio = (e) => radio(e.detail);

function radio(msg) {
  lastRadio = msg;
  if (!el.radio?.isConnected) return;
  el.radio.className = `f-card f-radio p${msg.prio}`;
  el.radio.innerHTML = `<span class="f-dim">${esc(msg.time)}</span> ${esc(msg.text)}`;
}

// ---------------------------------------------------------------- 20 Hz

function fast(f) {
  const d = f.delta;
  el.delta.textContent = d === null ? "—" : fmtGap(d).replace(/(\.\d\d)\d$/, "$1");
  el.delta.className = `f-huge ${d === null ? "" : d <= 0 ? "green" : "red"}`;
  el.cur.textContent = fmtLap(f.lapMs).slice(0, -2);
  el.invalid.textContent = f.invalid ? "kolo neplatné" : "";
  // Sector bars: done sectors coloured vs your best (green) / session best (purple), current one pulsing
  const p = latest?.player, purple = latest?.purple || [];
  el.sectorBars.forEach((bar, i) => {
    const t = i < 2 ? f.cs[i] : 0;
    let cls = "";
    if (i < f.sector && t) cls = t <= (purple[i] || 0) ? "sb" : t <= (p?.bestSectors[i] || Infinity) ? "pb" : "slow";
    else if (i === f.sector) cls = "live";
    bar.className = cls;
    bar.textContent = i < f.sector && t ? fmtSector(t) : `S${i + 1}`;
  });
  for (const w of el.wheels) {
    const t = f.tI[w.idx], wear = f.wear[w.idx];
    w.temp.textContent = `${t}°`;
    w.node.style.setProperty("--tc", tempColor(t));
    w.wear.textContent = `${wear.toFixed(0)} %`;
    w.wear.style.color = wearColor(wear);
  }
  el.fuel.textContent = `${f.fuelLaps >= 0 ? "+" : "−"}${Math.abs(f.fuelLaps).toFixed(1)}`;
  el.fuel.className = f.fuelLaps < -0.2 ? "red" : f.fuelLaps < 0.1 ? "yellow" : "green";
  el.ers.textContent = `${f.ers.toFixed(0)} %`;
  el.ersmode.textContent = f.ersMode;
  el.ersbar.style.width = `${clamp(f.ers, 0, 100)}%`;
  const pills = [];
  if (f.aero) {
    pills.push(`<span class="pill ${f.aero.mode ? "on" : ""}">AERO ${f.aero.mode ? "ROVINKA" : "ZATÁČKA"}</span>`);
    pills.push(`<span class="pill ${f.aero.otActive ? "on" : f.aero.otAvail ? "warn" : ""}">OVERTAKE</span>`);
  } else {
    pills.push(`<span class="pill ${f.drs ? "on" : f.drsOk ? "warn" : ""}">DRS</span>`);
  }
  if (f.pitLim) pills.push('<span class="pill warn">LIMITER</span>');
  el.pills.innerHTML = pills.join("");
}

// ---------------------------------------------------------------- 4 Hz

function ladderRows(s) {
  const race = s.session.isRace, cars = s.cars, me = cars.find((c) => c.me);
  if (!me) return "";
  if (s.player.lap !== gapMemory.lap) {  // remember gaps at the line to show the trend over the last lap
    gapMemory = { lap: s.player.lap, map: Object.fromEntries(cars.map((c) => [c.i, rel(c, me, race)])) };
  }
  const i = cars.indexOf(me);
  return cars.slice(Math.max(0, i - 2), i + 3).map((c) => {
    const gap = rel(c, me, race), then = gapMemory.map[c.i];
    let trend = "";
    if (!c.me && gap !== null && then !== undefined && then !== null && Math.abs(gap - then) >= 100) {
      // gap shrinking towards us: good if they are ahead (we catch), bad if behind (they catch)
      const closing = Math.abs(gap) < Math.abs(then);
      const good = c.pos < me.pos ? closing : !closing;
      trend = `<em class="${good ? "green" : "red"}">${closing ? "▼" : "▲"}${(Math.abs(gap - then) / 1000).toFixed(1)}</em>`;
    }
    const near = c.pos === me.pos - 1 || c.pos === me.pos + 1;
    const far = !near && !c.me;
    const gapText = c.me ? "TY" : gap === null ? "–" : fmtGap(gap).replace(/(\.\d)\d\d$/, "$1");
    const drs = race && !c.me && gap !== null && Math.abs(gap) < 1000 ? " drs" : "";
    return `<div class="f-rowc${c.me ? " me" : ""}${near ? " near" : ""}${far ? " far" : ""}${drs}" style="--team:${esc(c.color)}">
      <span class="f-p">P${c.pos}</span><span class="f-n">${esc(c.name)}</span>
      <span class="f-cmp" style="color:${esc(c.cmpColor)}">${esc(c.cmp)}</span>
      <span class="f-g">${gapText}${trend}</span></div>`;
  }).join("");
}

/** Gap of car c relative to me in ms: negative = ahead of me. */
function rel(c, me, race) {
  if (race) return c.gap === null || me.gap === null ? null : c.gap - me.gap;
  return c.best && me.best ? c.best - me.best : null;
}

function slow(s) {
  latest = s;
  const { player: p, session, strategy: st } = s;
  el.pos.textContent = `P${p.pos}`;
  el.posmeta.innerHTML = session.isRace
    ? `<b>Kolo ${Math.min(p.lap, session.totalLaps)}/${session.totalLaps}</b><span>start P${p.grid}</span>`
    : `<b>${fmtClock(session.timeLeft)}</b><span>zbývá</span>`;
  el.last.textContent = fmtLap(p.last);
  el.best.textContent = fmtLap(p.best);
  el.ladder.innerHTML = ladderRows(s);

  const flag = session.sc === "SC" ? ["yellow", "SAFETY CAR"] : session.sc === "VSC" ? ["yellow", "VIRTUÁLNÍ SAFETY CAR"]
    : p.flag === 3 ? ["yellow", "ŽLUTÁ VLAJKA"] : p.flag === 2 ? ["blue", "MODRÁ VLAJKA"] : null;
  el.flag.hidden = !flag;
  if (flag) { el.flag.className = `f-flag ${flag[0]}`; el.flag.textContent = flag[1]; }

  if (session.isRace) {
    const sim = st.sim, best = sim?.best;
    el.stratlabel.textContent = sim ? "Strategie · simulace" : "Strategie";
    if (st.pitNeeded && st.pitLap) {
      const tyre = st.nextCompound ? ` <span style="color:${esc(st.nextCompound.color)}">${esc(st.nextCompound.short)}</span>` : "";
      el.plan.innerHTML = `BOX ${st.pitLap}.${tyre}`;
    } else {
      el.plan.textContent = "DO CÍLE";
    }
    const lines = [];
    if (best) lines.push(`<div><span class="f-dim">Cíl odhadem</span> <b>P${best.finishPos}</b></div>`);
    if (st.rejoin) {
      const a = st.rejoin.ahead;
      lines.push(`<div><span class="f-dim">Box teď</span> <b>P${st.rejoin.pos}</b>${a ? ` za ${esc(a.name)} <b>+${a.gap.toFixed(1)}</b>` : ""}</div>`);
    }
    if (st.wearRate) lines.push(`<div><span class="f-dim">Gumy</span> <b>${st.wearNow.toFixed(0)} %</b> · ${st.wearRate.toFixed(1)} %/kolo</div>`);
    el.stratinfo.innerHTML = lines.join("");
  } else {
    el.stratlabel.textContent = s.session.isQuali ? "Kvalifikace" : "Trénink";
    const leader = s.cars[0];
    el.plan.textContent = p.pos === 1 ? "NEJRYCHLEJŠÍ" : leader?.best && p.best ? fmtGap(p.best - leader.best) : "—";
    el.stratinfo.innerHTML = `<div><span class="f-dim">Na P1</span> <b>${leader ? esc(leader.name) : "—"}</b></div>
      <div><span class="f-dim">Zbývá</span> <b>${fmtClock(session.timeLeft)}</b></div>`;
  }
}

function outlineUpdate(o) { outline = o; }

function drawMap() {
  if (!latest || !el.map?.isConnected) return;
  const box = el.map.parentElement.getBoundingClientRect();
  const cars = latest.cars.filter((c) => !["DNF", "OUT"].includes(c.st))
    .map((c) => ({ x: c.x, z: c.z, color: c.color, me: c.me, label: c.pos }));
  const ghost = latest.session.isRace ? latest.strategy?.rejoin?.ghost_m : null;
  drawTrack(el.map, Math.max(120, box.height - 4), outline, cars, { ghost, dot: 8, pad: 22 });
}

export default {
  id: "focus", title: "Závod", mount, hide, fast, slow, outline: outlineUpdate, wide: true,
  icon: '<path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/>',
};
