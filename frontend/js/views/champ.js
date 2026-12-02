// Drivers' and constructors' championship, with live projected points during a race.
import { esc } from "../util.js";

let el = {}, timer = 0, editing = false, last = null, storeRef = null;

function mount(host, store) {
  storeRef = store;
  host.innerHTML = `<div class="grid champ">
    <div class="card champ-head"><div>
        <h3 style="margin:0">Šampionát <span class="dim" id="ch-meta"></span></h3>
        <p class="muted" id="ch-note" style="font-size:.9rem;margin-top:6px"></p></div>
      <div class="champ-actions"><button class="btn" id="ch-edit">Upravit body</button>
        <button class="btn primary" id="ch-save" hidden>Uložit</button></div></div>
    <div class="card"><h3>Jezdci</h3><div id="ch-drivers"></div></div>
    <div class="card"><h3>Konstruktéři</h3><div id="ch-teams"></div></div>
  </div>`;
  el = {};
  for (const node of host.querySelectorAll("[id]")) el[node.id.slice(3)] = node;
  el.edit.onclick = () => { editing = !editing; render(); };
  el.save.onclick = () => {
    const base = {};
    for (const input of host.querySelectorAll("input[data-name]")) base[input.dataset.name] = Number(input.value) || 0;
    storeRef.send({ t: "champ_base", base });
    editing = false;
  };
  const poll = () => { if (!editing) store.send({ t: "champ" }); };
  poll();
  timer = setInterval(poll, 2000);
  if (store.champ) champ(store.champ);
}

function hide() { clearInterval(timer); editing = false; }

function champ(data) {
  last = data;
  if (el.drivers?.isConnected && !editing) render();
}

function arrow(r) {
  const moved = r.pos - r.livePos;
  return moved > 0 ? `<span class="green">▲${moved}</span>` : moved < 0 ? `<span class="red">▼${-moved}</span>` : "";
}

function table(rows, kind, live) {
  if (!rows.length) return '<p class="muted">Zatím žádná data.</p>';
  return `<div class="scroll-x"><table class="tower champ-table"><thead><tr><th>P</th><th class="l">${kind === "d" ? "Jezdec" : "Tým"}</th>
    ${kind === "d" ? "<th>Výhry</th>" : ""}<th>Body</th>${live ? "<th>Živě</th><th>Projekce</th>" : ""}</tr></thead><tbody>${
    rows.map((r) => `<tr class="${r.me ? "me" : ""}">
      <td>${live ? r.livePos : r.pos} ${live ? arrow(r) : ""}</td>
      <td class="l"><span class="teambar" style="background:${esc(r.color)}"></span>${esc(r.name)}${
        kind === "d" ? ` <span class="dim">${esc(r.team)}</span>` : ""}</td>
      ${kind === "d" ? `<td>${r.wins || ""}</td>` : ""}
      <td>${editing && kind === "d"
        ? `<input class="pts" type="number" inputmode="numeric" min="0" max="1000" data-name="${esc(r.name)}" value="${r.points}">`
        : `<b>${r.points}</b>`}</td>
      ${live ? `<td class="green">${r.live ? `+${r.live}` : ""}</td><td><b>${r.points + r.live}</b></td>` : ""}</tr>`).join("")}
    </tbody></table></div>`;
}

function render() {
  if (!last || !el.drivers?.isConnected) return;
  const live = last.liveRace && !editing;
  el.meta.textContent = `${last.races} ${last.races === 1 ? "závod" : last.races >= 2 && last.races <= 4 ? "závody" : "závodů"} uloženo${
    live ? ` · živě: ${last.sprint ? "sprint" : "závod"} ${last.track}` : ""}`;
  el.note.textContent = editing
    ? "Přepiš body podle tabulky ve hře (stav před dalším závodem) a ulož. Body z dalších závodů se pak přičítají samy."
    : last.races || last.hasBase
      ? "Body se po každém závodě přičtou automaticky z výsledků hry. Během závodu vidíš živou projekci podle aktuálních pozic."
      : "Začínáš uprostřed sezóny? Klepni na Upravit body a jednou přepiš body ze hry. Pak to aplikace počítá sama.";
  el.edit.textContent = editing ? "Zrušit" : "Upravit body";
  el.save.hidden = !editing;
  el.drivers.innerHTML = table(last.drivers, "d", live);
  el.teams.innerHTML = table(last.teams, "t", live);
}

export default {
  id: "champ", title: "Šampionát", mount, hide, champ, wide: true, always: true,
  icon: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
};
