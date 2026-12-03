// Radio / voice settings and a short how-to.
import { esc, prefs } from "../util.js";
import * as radio from "../radio.js";

let host = null, storeRef = null;

function render() {
  setTimeout(diag, 0);
  const s = radio.settings(), voices = radio.voices();
  const seg = (id, options, current) => `<div class="seg" data-seg="${id}">${options.map(([value, label]) =>
    `<button data-v="${value}" class="${String(value) === String(current) ? "on" : ""}">${label}</button>`).join("")}</div>`;
  host.innerHTML = `<div class="grid two">
    <div class="card"><h3>Hlas inženýra</h3>
      <div class="field"><span>Hlas</span>${seg("enabled", [[1, "Zapnutý"], [0, "Vypnutý"]], s.enabled ? 1 : 0)}</div>
      <div class="field"><span>Kdo mluví</span>${seg("source", [["pc", "PC – mužský hlas"], ["ipad", "iPad"]], s.source)}</div>
      ${s.source === "pc" ? `
        ${s.server.available ? `<div class="field"><span>Hlas z Windows</span><select id="st-pcvoice">${s.server.voices
          .filter((v) => String(v.lang).toLowerCase().startsWith("cs"))
          .map((v) => `<option ${v.name === s.server.voice ? "selected" : ""}>${esc(v.name)}</option>`).join("")}</select></div>
          <div class="field"><span>Rychlost řeči</span><input id="st-pcrate" type="range" min="0.8" max="1.6" step="0.05" value="${s.server.rate}"></div>
          <div class="field"><span>Výška hlasu</span><input id="st-pcpitch" type="range" min="0.6" max="1.2" step="0.05" value="${s.server.pitch}"></div>`
        : `<p class="note">${esc(s.server.error || "Hlas z PC není k dispozici.")} Zatím mluví iPad.<br>
          Ve Windows: <b>Nastavení → Čas a jazyk → Řeč → Přidat hlasy → Čeština</b> (hlas Jakub je mužský), pak restartuj aplikaci.</p>`}
        <div class="field"><span>Zvuk vysílačky</span>${seg("fx", [[1, "Týmové rádio"], [0, "Čistý hlas"]], s.fx ? 1 : 0)}</div>` : `
        <div class="field"><span>Hlas iPadu</span><select id="st-voice">${voices.length
          ? voices.map((v) => `<option ${v.name === s.voiceName ? "selected" : ""}>${esc(v.name)}</option>`).join("")
          : "<option>Český hlas nenalezen</option>"}</select></div>
        <div class="field"><span>Rychlost řeči</span><input id="st-rate" type="range" min="0.8" max="1.5" step="0.05" value="${s.rate}"></div>
        <div class="field"><span>Výška hlasu</span><input id="st-pitch" type="range" min="0.5" max="1.2" step="0.05" value="${s.pitch}"></div>
        <p class="help">iPad má pro češtinu jen ženský hlas. Nižší výška ho trochu prohloubí; opravdu mužský hlas je z PC.</p>`}
      <div class="field"><span>Hlasitost</span><input id="st-volume" type="range" min="0.2" max="1" step="0.05" value="${s.volume}"></div>
      <div class="field"><span>Zkouška</span><button class="btn" id="st-test">Rádio check</button></div>
    </div>
    <div class="card"><h3>Jak moc má inženýr mluvit</h3>
      <div class="field"><span>Upovídanost</span>${seg("verbosity", [[1, "Jen kritické"], [2, "Normální"], [3, "Všechno"]], storeRef.verbosity)}</div>
      <p class="help">Kritické hlášky (vlajky, safety car, box, penalizace, vážné poškození) zazní vždy a okamžitě.
        Ostatní si inženýr nechá na rovinku, aby tě nerušil v zatáčce.</p>
    </div>
    <div class="card span2"><h3>Diagnostika zvuku <span class="dim">když něco nehraje, pošli mi screenshot téhle karty</span></h3>
      <div class="diag-grid"><div id="st-diag"></div>
        <div class="diag-buttons">
          <button class="btn" id="st-tone">1. Test tónu</button>
          <button class="btn" id="st-ipad">2. Test hlasu iPadu</button>
          <button class="btn" id="st-pc">3. Test hlasu z PC</button>
        </div></div>
      <p class="help">1. tón = funguje zvuk iPadu vůbec · 2. = hlas iPadu (Zuzana) · 3. = mužský hlas z PC přes rádio.
        Když nehraje ani tón: zkontroluj hlasitost a tichý režim v Ovládacím centru iPadu.</p>
    </div>
    <div class="card span2"><h3>Velikost písma</h3>
      <div class="field"><span>Celá aplikace</span>${seg("scale", [[1, "Normální"], [1.15, "Velké"], [1.3, "Větší"], [1.5, "Obří"]],
        prefs.get("uiScale", 1.15))}</div>
      <p class="help">Na iPadu za jízdy doporučuju „Velké“ nebo „Větší“. Hlavní obrazovka <b>Závod</b> má čísla velká vždy.</p>
    </div>
    <div class="card span2"><h3>Dotazy z volantu</h3>
      <p class="help">Ve hře v <b>Settings → Controls → Edit</b> přiřaď tlačítkům akce <b>UDP Action 1–8</b>. Zmáčknutím se zeptáš bez sahání na iPad:</p>
      <ul class="help" style="columns:2;margin-top:8px">
        <li>UDP Action 1 – odstupy</li><li>UDP Action 2 – pneumatiky</li><li>UDP Action 3 – palivo</li>
        <li>UDP Action 4 – strategie</li><li>UDP Action 5 – počasí</li><li>UDP Action 6 – poškození</li>
        <li>UDP Action 7 – tempo</li><li>UDP Action 8 – zopakuj poslední</li></ul>
    </div>
    <div class="card span2"><h3>Tipy pro iPad</h3>
      <ul class="help">
        <li>V Safari dej <b>Sdílet → Přidat na plochu</b> – aplikace poběží na celou obrazovku.</li>
        <li>Aby displej nezhasínal: <b>Nastavení → Displej a jas → Uzamčení → Nikdy</b>.</li>
        <li>iPad i PC musí být ve stejné síti; adresu ukazuje okno aplikace na PC po spuštění.</li>
      </ul>
    </div>
  </div>`;
}

function diag() {
  const node = host?.querySelector("#st-diag");
  if (!node) return;
  const s = radio.settings(), d = s.diag, srv = s.server;
  const row = (k, v, cls = "") => `<div class="kv"><span>${k}</span><b class="${cls}">${v}</b></div>`;
  node.innerHTML =
    row("Hlas inženýra", s.enabled ? "zapnutý" : "VYPNUTÝ", s.enabled ? "green" : "red") +
    row("Kdo má mluvit", s.source === "pc" ? "PC (mužský hlas)" : "iPad") +
    row("Hlas z PC", srv.available ? esc(srv.voice) : esc(srv.error || "nedostupný"), srv.available ? "green" : "yellow") +
    row("Zvuk iPadu (Web Audio)", esc(s.ctxState), s.ctxState === "running" ? "green" : "red") +
    row("Český hlas iPadu", radio.voices().length ? esc(radio.voices()[0].name) : "nenalezen",
      radio.voices().length ? "green" : "yellow") +
    row("Odehráno hlášek", `${d.played} (PC ${d.pc}, iPad ${d.ipad})`) +
    row("Poslední hláška šla přes", esc(d.lastPath || "—")) +
    row("Poslední chyba", esc(d.lastError || "žádná"), d.lastError ? "red" : "green");
}

function mount(root, store) {
  host = root; storeRef = store;
  render();
  root.onclick = (e) => {
    const button = e.target.closest(".seg button");
    if (button) {
      const kind = button.parentElement.dataset.seg, value = Number(button.dataset.v);
      if (kind === "verbosity") { store.verbosity = value; store.send({ t: "verbosity", v: value }); }
      else if (kind === "scale") { prefs.set("uiScale", value); document.documentElement.style.fontSize = `${15 * value}px`; }
      else if (kind === "source") radio.configure({ source: button.dataset.v });
      else radio.configure({ [kind]: Boolean(value) });
      if (kind === "enabled" && value) radio.unlock();
      render();
    } else if (e.target.id === "st-test" || e.target.id === "st-pc") {
      radio.unlock(); store.send({ t: "query", q: "radio_check" });
    } else if (e.target.id === "st-tone") radio.testTone();
    else if (e.target.id === "st-ipad") radio.testIpadVoice();
    setTimeout(diag, 300);
  };
  root.onchange = (e) => {
    if (e.target.id === "st-voice") radio.configure({ voiceName: e.target.value });
    if (e.target.id === "st-rate") radio.configure({ rate: Number(e.target.value) });
    if (e.target.id === "st-volume") radio.configure({ volume: Number(e.target.value) });
    if (e.target.id === "st-pitch") radio.configure({ pitch: Number(e.target.value) });
    if (e.target.id === "st-pcvoice") store.send({ t: "tts", voice: e.target.value });
    if (e.target.id === "st-pcrate") store.send({ t: "tts", rate: Number(e.target.value) });
    if (e.target.id === "st-pcpitch") store.send({ t: "tts", pitch: Number(e.target.value) });
  };
  document.addEventListener("voices", onVoices);
  document.addEventListener("audiodiag", diag);
  diagTimer = setInterval(diag, 1000);
}
let diagTimer = 0;
const onVoices = () => { if (host?.isConnected) render(); };
function hide() {
  document.removeEventListener("voices", onVoices);
  document.removeEventListener("audiodiag", diag);
  clearInterval(diagTimer);
  host.onclick = host.onchange = null;
}
function verbosity() { render(); }

export default {
  id: "settings", title: "Nastavení", mount, hide, verbosity, always: true,
  icon: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>',
};
