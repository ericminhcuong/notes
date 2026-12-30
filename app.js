/* Mes notes — carnet hors ligne, synchronisé avec Google Drive (dossier « Mes notes »). */
(() => {
"use strict";

/* ===== Réglages ===== */
const CONFIG = {
  API: "https://script.google.com/macros/s/AKfycbzrB_JQ27da6ES1OQoHV2QE9y8z_yZGOoGBOj4rSZkn8-cd8Vz3sGVLeNB4F-zo2jqx/exec",   // relais Apps Script (compte emc.castaing) ; la clé arrive par le lien d'installation
};

const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = p => p + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ===== Stockage sur l'appareil (IndexedDB) ===== */
let _db;
function idb(){ return _db || (_db = new Promise((ok, ko) => {
  const r = indexedDB.open("mesnotes", 1);
  r.onupgradeneeded = () => { r.result.createObjectStore("notes", {keyPath:"id"}); r.result.createObjectStore("kv"); };
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
})); }
async function tx(store, mode, fn){ const d = await idb(); return new Promise((ok, ko) => { const t = d.transaction(store, mode); const s = t.objectStore(store); const res = fn(s); t.oncomplete = () => ok(res instanceof IDBRequest ? res.result : res); t.onerror = () => ko(t.error); }); }
const dbAll = () => tx("notes", "readonly", s => s.getAll());
const dbPut = n => tx("notes", "readwrite", s => s.put(n));
const dbPutMany = arr => tx("notes", "readwrite", s => arr.forEach(n => s.put(n)));
const dbDel = id => tx("notes", "readwrite", s => s.delete(id));
const kvGet = k => tx("kv", "readonly", s => s.get(k));
const kvSet = (k, v) => tx("kv", "readwrite", s => s.put(v, k));

/* ===== État ===== */
const S = { notes:{}, q:"", main:{kind:"note", id:null}, showAll:60, archive:null, archShow:150, afolder:"" };
let FOLD = {pinned:false, notes:false}; try{ Object.assign(FOLD, JSON.parse(localStorage.getItem("mn.fold")||"{}")); }catch(e){}
const live = () => Object.values(S.notes).filter(n => !n.deleted);
const plainNotes = () => live().filter(n => n.kind === "note" && !n._new);
/* photos : réduites (1400 px, JPEG) pour rester légères, gardées sur l'appareil et dans le Drive */
async function shrinkImage(file){
  const url = URL.createObjectURL(file);
  try{ const im = await new Promise((ok,ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const k = Math.min(1, 1400 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement("canvas");
    c.width = Math.round(im.naturalWidth*k); c.height = Math.round(im.naturalHeight*k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0,0,c.width,c.height); g.drawImage(im, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", .8);
  } finally { URL.revokeObjectURL(url); }
}
async function addImages(files){
  const t = $("#text"), n = S.notes[S.main.id]; if(!t || t.readOnly || !n || n.kind!=="note") return;
  let ins = "";
  for(const f of files){ if(!/^image\//.test(f.type)) continue;
    try{ const data = await shrinkImage(f); const im = {id:uid("img"), kind:"img", title:"Photo", body:data, pinned:false, created:Date.now(), updated:Date.now()}; await save(im); ins += `\n![photo](img:${im.id})\n`; }
    catch(_){ toast("Photo illisible"); } }
  if(!ins) return;
  const p = t.selectionEnd ?? t.value.length; t.setRangeText(ins, p, p, "end"); t.dispatchEvent(new Event("input")); commit(); renderGallery();
}
function renderGallery(){
  const g = $("#gal"), t = $("#text"); if(!g || !t) return;
  const ids = [...t.value.matchAll(/!\[[^\]]*\]\(img:([\w-]+)\)/g)].map(m=>m[1]);
  g.innerHTML = ids.map(id => { const im = S.notes[id]; return im && !im.deleted ? `<img src="${esc(im.body)}" alt="" loading="lazy">` : ""; }).join("");
}
function special(kind, title){
  let n = live().find(x => x.kind === kind);
  if(!n){ n = {id:kind, kind, title, body:"", pinned:false, created:Date.now(), updated:Date.now(), dirty:false}; S.notes[n.id] = n; dbPut(n); }
  return n;
}
async function save(n){ n.dirty = true; S.notes[n.id] = n; const c = {...n}; delete c._new; await dbPut(c); scheduleSync(); }

/* ===== Dates ===== */
function fmtShort(ms){ if(!ms) return ""; const d=new Date(ms), n=new Date();
  if(d.toDateString()===n.toDateString()) return d.toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"});
  if(n-d < 6*864e5) return d.toLocaleDateString("fr-FR",{weekday:"long"});
  return d.toLocaleDateString("fr-FR",{day:"2-digit",month:"2-digit",year:"2-digit"}); }
const fmtLong = ms => ms ? new Date(ms).toLocaleDateString("fr-FR",{day:"numeric",month:"long",year:"numeric"})+" à "+new Date(ms).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}) : "";
const fullText = n => (n.title||"") + (n.body ? "\n" + n.body : "");
const snippet = n => (n.body||"").replace(/!\[[^\]]*\]\(img:[\w-]+\)/g," Photo ").replace(/^---\n[\s\S]*?\n---\n?/,"").replace(/[#*>\[\]_`-]/g," ").replace(/\s+/g," ").trim().slice(0,90);
const setPane = p => $("#app").dataset.pane = p;

/* ===== À faire : une note-liste « - [ ] … » ===== */
const RX_TODO = /^(\s*[-*] \[)( |x|X)(\] )(.*)$/;
function parseTodos(body){ return (body||"").split("\n").map((l,ln) => { const m = l.match(RX_TODO); return m && {ln, done:m[2]!==" ", text:m[4]}; }).filter(Boolean).map((t,i)=>({...t, i})); }
/* réécrit la note en gardant toutes ses lignes : seules les cases changent (cochée, texte, retirée) ; les nouvelles se placent avant la première case */
function writeTodos(list, body){
  const by = new Map(list.filter(t=>t.ln!=null).map(t=>[t.ln,t])), neu = list.filter(t=>t.ln==null).map(t=>`- [${t.done?"x":" "}] ${t.text}`), out = [];
  let placed = !neu.length;
  (body||"").split("\n").forEach((l,ln) => { const m = l.match(RX_TODO); if(!m){ out.push(l); return; }
    if(!placed){ out.push(...neu); placed = true; }
    const t = by.get(ln); if(t) out.push(m[1] + (t.done === (m[2]!==" ") ? m[2] : t.done?"x":" ") + m[3] + t.text); });
  if(!placed){ if(out.length && out[out.length-1]==="") out.splice(out.length-1, 0, ...neu); else out.push(...neu, ""); }
  return out.join("\n"); }
function todoNote(){ return special("todo", "À faire"); }

/* ===== Barre de côté ===== */
function noteItem(n){
  const on = S.main.kind==="note" && S.main.id===n.id;
  return `<button class="item ${on?"on":""}" data-nid="${esc(n.id)}"><div class="t">${esc(n.title||"Nouvelle note")}</div><div class="s"><span class="d">${esc(fmtShort(n.updated))}</span>${esc(snippet(n))||"Aucun texte"}</div></button>`;
}
function renderSide(){
  const q = S.q.trim().toLowerCase();
  let ns = plainNotes();
  if(q){ const fq = sfold(q); ns = ns.filter(n => sfold(fullText(n)).includes(fq)); }
  ns.sort((a,b)=>b.updated-a.updated);
  const pinned = ns.filter(n=>n.pinned), rest = ns.filter(n=>!n.pinned);
  const openTodos = parseTodos((live().find(n=>n.kind==="todo")||{}).body).filter(t=>!t.done).length;
  const fold = (key,label,count,inner) => { const open = q ? true : FOLD[key];
    return `<button class="fold" data-fold="${key}" aria-expanded="${open}"><span class="chev">›</span>${label}<span class="n">${count||""}</span></button>` + (open ? `<div class="sub">${inner}</div>` : ""); };
  let h = "";
  if(!q){
    h += `<button class="item row ${S.main.kind==="codes"?"on":""}" data-go="codes">Codes</button>`;
    h += `<button class="item row ${S.main.kind==="todo"?"on":""}" data-go="todo">À faire <span class="n">${openTodos||""}</span></button>`;
    h += `<button class="item row ${S.main.kind==="graph"?"on":""}" data-go="graph">Graphe</button>`;
  }
  if(q){ const fq = sfold(q); for(const [k,label] of [["codes","Codes"],["todo","À faire"]]){ const sn = live().find(n=>n.kind===k); if(sn && sfold(fullText(sn)).includes(fq)) h += `<button class="item row" data-go="${k}">${label}</button>`; } }
  if(pinned.length || !q) h += fold("pinned","Épinglées",pinned.length, pinned.length ? pinned.map(noteItem).join("") : `<div class="more">Aucune note épinglée</div>`);
  let inner = rest.length ? rest.slice(0, q?200:S.showAll).map(noteItem).join("") : `<div class="more">${q?"Aucune note":"Pas encore de note"}</div>`;
  if(!q && rest.length > S.showAll) inner += `<button class="more" data-act="showmore">Afficher les ${rest.length-S.showAll} autres…</button>`;
  h += fold("notes","Notes",rest.length,inner);
  if(q){
    if(S.archive && S.archive.length){ const am = archMatches(q,""); if(am.length) h += `<div class="s-label">Archive Evernote (${am.length})</div>` + am.slice(0,40).map(([n,i])=>`<button class="item" data-aid="${i}"><div class="t">${esc(n.t||"Sans titre")}</div><div class="s"><span class="d">${esc(fmtShort(n.u))}</span>${esc(n.f||"")}</div></button>`).join(""); }
    else if(!S.archive){ h += `<div class="more">Recherche dans l'archive Evernote…</div>`; if(!S._archLoading){ S._archLoading = true; loadArchive().then(() => { S._archLoading = false; if(S.q.trim()) renderSide(); }); } }
  } else {
    h += `<button class="item row ${S.main.kind==="archive"?"on":""}" data-go="archive">Archive Evernote <span class="n">${S.archCount||""}</span></button>`;
    if(S.trash && S.trash.length) h += `<button class="item row ${S.main.kind==="trash"?"on":""}" data-go="trash">Supprimées récemment <span class="n">${S.trash.length}</span></button>`;
  }
  $("#side").innerHTML = h;
}
$("#q").addEventListener("input", e => { clearTimeout(e.target._t); e.target._t = setTimeout(() => { S.q = e.target.value; renderSide(); HIT.cur = 0; markHits(true); }, 120); });
$("#side").addEventListener("click", e => {
  const fb = e.target.closest("[data-fold]"); if(fb && !S.q.trim()){ const k=fb.dataset.fold; FOLD[k]=!FOLD[k]; try{ localStorage.setItem("mn.fold", JSON.stringify(FOLD)); }catch(_){} renderSide(); return; }
  const a = e.target.closest("[data-act]")?.dataset.act;
  if(a==="showmore"){ S.showAll += 200; renderSide(); return; }
  if(a==="searcharch"){ loadArchive().then(renderSide); return; }
  const g = e.target.closest("[data-go]"); if(g){ const k=g.dataset.go; if(k==="codes") show({kind:"codes", id:special("codes","Codes").id}); else { if(k==="graph"){ S.gnote = null; S.gterm = null; } show({kind:k}); } return; }
  const n = e.target.closest("[data-nid]"); if(n){ show({kind:"note", id:n.dataset.nid}); return; }
  const ar = e.target.closest("[data-aid]"); if(ar){ show({kind:"anote", idx:+ar.dataset.aid}); return; }
});
$("#newBtn").onclick = () => newNote();
$("#status").style.cursor = "pointer"; $("#status").title = "Voir l'état";
$("#status").addEventListener("click", () => show({kind:"etat"}));

/* ===== Page de droite ===== */
const ico = {
  pinOff:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/></svg>`,
  pinOn:`<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent)"><path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4H6l4-4z"/></svg>`,
  trash:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/></svg>`,
  photo:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="11" r="2"/><path d="M21 17l-5-5-9 8"/></svg>`,
  neu:`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
};

/* ===== Recherche dans la note : aller au mot cherché ===== */
const DIA = /[̀-ͯ]/g;
const sfold = s => (s||"").normalize("NFD").replace(DIA,"").toLowerCase().replace(/[’']/g,"'");
function findAll(text, q){
  q = sfold(q.trim()); if(!q) return [];
  let f = "", map = [];
  for(let i=0;i<text.length;i++){ const c = text[i]; let k = c.normalize("NFD").replace(DIA,"").toLowerCase(); if(c==="’") k="'"; for(let j=0;j<k.length;j++){ f += k[j]; map.push(i); } }
  const out = []; let at = f.indexOf(q);
  while(at >= 0){ out.push([map[at], map[at+q.length-1]+1]); at = f.indexOf(q, at+q.length); }
  return out;
}
let HIT = {list:[], cur:0};
/* liens dans le texte : adresses web, e-mails, [[notes]] et #tags deviennent cliquables */
const RX_SPAN = /(\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}»]|\bwww\.[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}»])|([\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,})|(\[\[[^\]\n]+\]\])|((?:^|(?<=[\s(]))#[\p{L}\p{N}_\-/]*\p{L}[\p{L}\p{N}_\-/]*)/giu;
function spansOf(text){ const out = [];
  { const e = text.indexOf("\n"); const b = e < 0 ? text.length : e; if(b > 0) out.push({a:0, b, cls:"ti", bg:true}); }
  for(const m of text.matchAll(/^[ \t]*[-*] (\[[ xX]\])(.*)$/gm)){ const a = m.index + m[0].indexOf("["); out.push({a, b:a+3, cls:"cb"}); if(/x/i.test(m[1][1]) && m[2]) out.push({a:a+3, b:a+3+m[2].length, cls:"done", bg:true}); }
  for(const m of text.matchAll(/!\[[^\]\n]*\]\(img:[\w-]+\)/g)) out.push({a:m.index, b:m.index+m[0].length, cls:"im"});
  for(const m of text.matchAll(RX_SPAN)){ const a = m.index, b = a + m[0].length; if(out.some(s => !s.bg && a < s.b && b > s.a)) continue;
  out.push(m[1] ? {a, b, cls:"u", href: /^www\./i.test(m[1]) ? "https://"+m[1] : m[1]} : m[2] ? {a, b, cls:"u", href:"mailto:"+m[2]} : m[3] ? {a, b, cls:"wl", note:m[3].slice(2,-2)} : {a, b, cls:"tg", tag:m[4].slice(1)}); } return out.sort((x,y)=>x.a-y.a); }
const spanAt = (text, pos) => spansOf(text).filter(s => !s.bg).find(s => pos >= s.a && (pos < s.b || (s.cls==="cb" && pos===s.b)) && !(pos === s.a && !["u","cb"].includes(s.cls))) || null;
function followSpan(sp){
  if(sp.href){ window.open(sp.href, "_blank", "noopener"); $("#text")?.blur(); return; }
  if(sp.note){ const n = findByTitle(sp.note); if(n){ commit(); show({kind:"note", id:n.id}); } else toast(`Pas de note « ${sp.note.split("|")[0]} »`); return; }
  if(sp.tag){ commit(); openTerm("#"+fold(sp.tag)); }
}
let paintT = 0;
const paintSoon = () => { if(paintT) return; paintT = requestAnimationFrame(() => { paintT = 0; paintHL(); }); };
function paintHL(){
  const t = $("#text"), hl = $("#hl"); if(!t || !hl) return;
  const v = t.value, sp = spansOf(v), hits = HIT.list || [];
  const cuts = new Set([0, v.length]); sp.forEach(s => { cuts.add(s.a); cuts.add(s.b); }); hits.forEach(([a,b]) => { cuts.add(a); cuts.add(b); });
  const xs = [...cuts].sort((a,b)=>a-b); let h = "";
  for(let k=0; k<xs.length-1; k++){ const a = xs[k], b = xs[k+1]; if(a===b) continue;
    const cls = sp.filter(s => s.a <= a && b <= s.b).map(s=>s.cls).join(" ");
    const hi = hits.findIndex(([x,y]) => x <= a && b <= y);
    let piece = esc(v.slice(a,b)); if(hi >= 0) piece = `<mark${hi===HIT.cur?' class="cur"':''}>${piece}</mark>`;
    h += cls ? `<span class="${cls}">${piece}</span>` : piece; }
  hl.innerHTML = h + "\n";
}
function markHits(jump){
  const t = $("#text"), hl = $("#hl"); if(!t || !hl) return;
  const q = (S.q||"").trim();
  HIT.list = q ? findAll(t.value, q) : [];
  if(HIT.cur >= HIT.list.length) HIT.cur = 0;
  paintHL(); renderHitBar();
  if(!HIT.list.length) return;
  if(jump) scrollToHit();
}
function scrollToHit(){
  const m = document.querySelector("#hl mark.cur"), pg = $(".page"), t = $("#text"); if(!m || !pg) return;
  const y = m.getBoundingClientRect().top - pg.getBoundingClientRect().top + pg.scrollTop;
  pg.scrollTo({top: Math.max(0, y - pg.clientHeight/3), behavior: "smooth"});
  const [a,b] = HIT.list[HIT.cur] || []; if(t && a!=null){ try{ t.setSelectionRange(a,b); }catch(_){} }
}
function stepHit(d){ if(!HIT.list.length) return; HIT.cur = (HIT.cur + d + HIT.list.length) % HIT.list.length; markHits(true); }
function renderHitBar(){
  let bar = $("#hitbar");
  if(!HIT.list.length || !["note","codes","anote"].includes(S.main.kind)){ if(bar) bar.remove(); return; }
  if(!bar){ bar = document.createElement("div"); bar.id = "hitbar"; document.body.appendChild(bar); }
  bar.innerHTML = `<span>« ${esc(S.q.trim())} » ${HIT.cur+1}/${HIT.list.length}</span><button data-hit="-1" aria-label="Précédent">↑</button><button data-hit="1" aria-label="Suivant">↓</button><button data-hit="0" aria-label="Fermer">×</button>`;
}
document.addEventListener("click", e => { const b = e.target.closest("[data-hit]"); if(!b) return; const d = +b.dataset.hit;
  if(d) stepHit(d); else { const q=$("#q"); q.value=""; S.q=""; HIT={list:[],cur:0}; markHits(false); renderSide(); } });
const backBtn = `<button class="back" data-act="back">‹ Notes</button>`;
function show(m){ leaveNote(); S.main = m; renderMain(); renderSide(); setPane("main"); $(".page").scrollTop = 0; }
function grow(t){ const pic = /\]\(img:/.test(t.value); t.style.minHeight = pic ? "0" : ""; t.style.height="auto"; t.style.height=Math.max(t.scrollHeight, innerHeight*(pic?0.05:0.7))+"px"; }
function editor(n, editable=true){
  $("#page").innerHTML = `<div class="tw"><div class="hl" id="hl" aria-hidden="true"></div><textarea id="text" spellcheck="true" placeholder="Écris…" ${editable?"":"readonly"}>${esc(fullText(n))}</textarea></div><div class="gal" id="gal"></div><div class="links" id="links"></div>`;
  const t = $("#text"); grow(t);
  if(editable){
    t.addEventListener("paste", e => { const fs = [...(e.clipboardData?.files||[])].filter(f=>/^image\//.test(f.type)); if(fs.length){ e.preventDefault(); addImages(fs); } });
    t.addEventListener("drop", e => { const fs = [...(e.dataTransfer?.files||[])].filter(f=>/^image\//.test(f.type)); if(fs.length){ e.preventDefault(); addImages(fs); } });
    t.addEventListener("keydown", e => {   // Entrée dans une liste à cocher : nouvelle case ; sur une case vide : fin de la liste
      if(e.key!=="Enter" || e.shiftKey || e.isComposing || t.selectionStart!==t.selectionEnd) return;
      const v = t.value, p = t.selectionStart, ls = v.lastIndexOf("\n", p-1)+1, line = v.slice(ls, p), m = line.match(/^(\s*)([-*]) \[[ xX]\] ?(.*)$/);
      if(!m) return; e.preventDefault();
      if(!m[3].trim()){ t.setRangeText("", ls, p, "end"); } else t.setRangeText(`\n${m[1]}${m[2]} [ ] `, p, p, "end");
      t.dispatchEvent(new Event("input")); });
  }
  renderGallery();
  if(editable) t.addEventListener("input", () => { grow(t); dirty = true; scheduleCommit(); if(HIT.list.length) markHits(false); else paintSoon(); });
  t.addEventListener("click", e => { if(e.altKey || t.selectionStart !== t.selectionEnd) return; const sp = spanAt(t.value, t.selectionStart); if(!sp) return;
    if(sp.cls==="cb"){ if(t.readOnly) return; const done = /x/i.test(t.value[sp.a+1]); t.setRangeText(done ? "[ ]" : "[x]", sp.a, sp.b, "preserve"); t.setSelectionRange(sp.b+1, sp.b+1); t.dispatchEvent(new Event("input")); return; }
    if(sp.cls==="im") return;
    e.preventDefault(); followSpan(sp); });
  paintHL();
  renderLinks();
  HIT = {list:[], cur:0};
  if((S.q||"").trim()) requestAnimationFrame(() => markHits(true)); else renderHitBar();
}
function renderMain(){
  const m = S.main, bar = $("#bar");
  if(m.kind!=="graph") stopGraph();
  $("#page").classList.toggle("wide", m.kind==="graph");
  if(m.kind==="graph"){ renderGraph().catch(e => { $("#page").innerHTML = `<div class="empty">Le graphe n'a pas pu s'afficher. Tes notes ne sont pas touchées.</div>`; }); return; }
  if(m.kind==="note" || m.kind==="codes"){
    const n = S.notes[m.id]; if(!n || n.deleted){ newNote(); return; }
    const plain = n.kind==="note";
    bar.innerHTML = `${backBtn}
      ${plain?`<button class="icon" data-act="pin" title="${n.pinned?"Désépingler":"Épingler"}">${n.pinned?ico.pinOn:ico.pinOff}</button>`:""}
      <span class="when" id="when">${n._new?"":esc(fmtLong(n.updated))}</span>
      ${plain?`<button class="icon" data-act="photo" title="Ajouter une photo">${ico.photo}</button><button class="icon" data-act="del" title="Supprimer">${ico.trash}</button>`:""}
      <button class="icon" data-act="new" title="Nouvelle note">${ico.neu}</button>`;
    editor(n);
    if(n._new) setTimeout(() => $("#text") && $("#text").focus(), 30);
  } else if(m.kind==="todo"){
    bar.innerHTML = `${backBtn}<span class="when"></span>`;
    const list = parseTodos(todoNote().body), open = list.filter(t=>!t.done), done = list.filter(t=>t.done);
    const row = t => `<div class="todo" data-ti="${t.i}"><button class="chk ${t.done?"done":""}" data-act="toggle" aria-label="Cocher"></button><div class="tt ${t.done?"done":""}" contenteditable="${!t.done}" data-act="edit">${esc(t.text)}</div><button class="x" data-act="tdel" aria-label="Supprimer">×</button></div>`;
    $("#page").innerHTML = `<h2>À faire</h2><input class="add" id="addTodo" placeholder="+ Ajouter (Entrée)">` +
      (open.length ? open.map(row).join("") : `<div class="empty">Rien à faire.</div>`) +
      (done.length ? `<details><summary>Fait (${done.length})</summary>${done.map(row).join("")}</details>` : "");
    $("#addTodo").addEventListener("keydown", e => { if(e.key==="Enter" && !e.isComposing){ const v=e.target.value.trim(); if(v){ const l=parseTodos(todoNote().body); l.unshift({text:v,done:false}); setTodos(l); renderMain(); $("#addTodo").focus(); } } });
  } else if(m.kind==="etat"){
    bar.innerHTML = `${backBtn}<span class="when"></span>`; renderEtat();
  } else if(m.kind==="trash"){
    bar.innerHTML = `${backBtn}<span class="when"></span>`; renderTrash();
  } else if(m.kind==="archive"){
    bar.innerHTML = `${backBtn}<span class="when"></span>`; renderArchive();
  } else if(m.kind==="anote"){
    const n = S.archive && S.archive[m.idx]; if(!n){ show({kind:"archive"}); return; }
    bar.innerHTML = `${backBtn}${m.from==="graph"?`<button class="keep" data-act="tograph">‹ Graphe</button>`:""}<span class="when">Archive Evernote${n.f?" · "+esc(n.f):""}</span><button class="keep" data-act="keep">Ramener dans mes notes</button>`;
    editor({title:n.t, body:n.b}, false);
  }
}
function setTodos(list){ const n = todoNote(); n.body = writeTodos(list, n.body); n.updated = Date.now(); save(n); renderSide(); }

/* écriture : la première ligne est le titre */
let dirty = false, commitT = null;
function scheduleCommit(){ clearTimeout(commitT); commitT = setTimeout(commit, 500); }
function commit(){
  clearTimeout(commitT); if(!dirty) return; dirty = false;
  const n = S.notes[S.main.id], t = $("#text"); if(!n || !t || t.readOnly) return;
  const v = t.value; if(!v.trim() && n.kind==="note") return;
  const i = v.indexOf("\n");
  n.title = (i<0?v:v.slice(0,i)).trim().replace(/^#+\s*/,"").slice(0,120) || (n.kind==="codes"?"Codes":"");
  n.body = i<0 ? "" : v.slice(i+1); n.updated = Date.now(); delete n._new;
  save(n); const w=$("#when"); if(w) w.textContent = fmtLong(n.updated);
  renderSide(); renderLinks(); renderGallery();
}
function leaveNote(){
  if(!(S.main.kind==="note" || S.main.kind==="codes")) return;
  commit();
  const n = S.notes[S.main.id], t = $("#text");
  if(n && n.kind==="note" && t && !t.value.trim()){ if(n._new){ delete S.notes[n.id]; } else { if(n.title || (n.body||"").trim()) toTrash(n); n.deleted = true; n.updated = Date.now(); save(n); } }
}
function newNote(){
  leaveNote();
  const n = {id:uid("n"), kind:"note", title:"", body:"", pinned:false, created:Date.now(), updated:Date.now(), _new:true};
  S.notes[n.id] = n; S.main = {kind:"note", id:n.id}; renderMain(); renderSide(); setPane("main");
}
/* ===== Supprimer, annuler, raccourcis clavier, menu clic droit ===== */
let lastDel = null;
const visibleIds = () => [...document.querySelectorAll("#side [data-nid]")].map(b => b.dataset.nid);
function focusItem(id){ const b = id && document.querySelector(`#side [data-nid="${CSS.escape(id)}"]`); if(b){ b.focus({preventScroll:true}); b.scrollIntoView({block:"nearest"}); } }
function delNote(id){
  const n = S.notes[id]; if(!n || n.kind!=="note") return;
  const isCur = S.main.kind==="note" && S.main.id===id;
  if(isCur){ clearTimeout(commitT); if(dirty){ commit(); } dirty = false; }
  if(!n.title && !n.body && n._new){ delete S.notes[id]; if(isCur) newNote(); return; }
  const ids = visibleIds(), i = ids.indexOf(id), next = ids[i+1] || ids[i-1];
  lastDel = {...n}; delete lastDel._new;
  if(n.title || (n.body||"").trim()) toTrash(n);
  if(n._new) delete S.notes[id]; else { n.deleted = true; n.updated = Date.now(); save(n); }
  if(isCur){ if(next && innerWidth > 520){ S.main = {kind:"note", id:next}; renderMain(); } else { S.main = {kind:"note", id:null}; newNote(); if(innerWidth <= 520) setPane("list"); } }
  renderSide(); if(isCur && next) focusItem(next);
  toast("Note supprimée", "Annuler", undoDel, 6000);
}
/* corbeille : une copie de chaque note supprimée reste 30 jours sur l'appareil */
const TRASH_DAYS = 30;
async function getTrash(){ if(!S.trash){ S.trash = ((await kvGet("trash").catch(()=>null)) || []).filter(x => Date.now() - x.at < TRASH_DAYS*864e5); } return S.trash; }
async function toTrash(n){ const t = await getTrash(); t.unshift({id:n.id, title:n.title||"", body:n.body||"", pinned:!!n.pinned, created:n.created||Date.now(), at:Date.now()}); if(t.length > 300) t.length = 300; kvSet("trash", t).catch(()=>{}); renderSide(); }
async function restoreTrash(i){ const t = await getTrash(), x = t[i]; if(!x) return; t.splice(i,1); kvSet("trash", t).catch(()=>{});
  const ex = S.notes[x.id]; if(ex && !ex.deleted){ toast("Cette note est déjà là"); renderMain(); renderSide(); return; }
  const n = {id: ex ? uid("n") : x.id, kind:"note", title:x.title, body:x.body, pinned:x.pinned, created:x.created, updated:Date.now()};
  save(n); toast("Note rétablie"); show({kind:"note", id:n.id}); }
async function dropTrash(i){ const t = await getTrash(); t.splice(i,1); kvSet("trash", t).catch(()=>{}); renderMain(); renderSide(); }
async function renderTrash(){
  const t = await getTrash(); if(S.main.kind!=="trash") return;
  $("#page").innerHTML = `<h2>Supprimées récemment</h2><div class="hint" style="margin:-6px 0 10px">Gardées ${TRASH_DAYS} jours sur cet appareil.</div>` + (t.length ? t.map((x,i)=>`<div class="trow"><div class="tx"><div class="t">${esc(x.title||"Sans titre")}</div><div class="s">supprimée ${esc(fmtShort(x.at))} — ${esc((x.body||"").replace(/\s+/g," ").slice(0,90))}</div></div><button class="pill" data-trestore="${i}">Rétablir</button><button class="x" data-tdrop="${i}" aria-label="Effacer pour de bon">×</button></div>`).join("") : `<div class="empty">Aucune note supprimée.</div>`);
}
function undoDel(){
  const c = lastDel; if(!c) return; lastDel = null;
  let n = S.notes[c.id];
  if(n){ n.deleted = false; n.updated = c.updated; }
  else { n = {...c, deleted:false, driveId:null, driveMod:null}; S.notes[n.id] = n; }
  save(n); show({kind:"note", id:n.id}); focusItem(n.id); toast("Note rétablie");
}
function pinNote(id){ const n = S.notes[id]; if(!n || n._new) return; n.pinned = !n.pinned; save(n); renderSide(); if(S.main.id===id) renderMain(); }
function dupNote(id){ const n = S.notes[id]; if(!n) return; commit();
  const c = {id:uid("n"), kind:"note", title:(n.title||"Note")+" (copie)", body:n.body||"", pinned:false, created:Date.now(), updated:Date.now()};
  save(c); show({kind:"note", id:c.id}); }
function closeMenu(){ const m = $("#ctx"); if(m) m.remove(); }
function openMenu(x, y, id){
  closeMenu(); const n = S.notes[id]; if(!n) return;
  const m = document.createElement("div"); m.id = "ctx"; m.className = "ctx";
  m.innerHTML = `<button data-m="open">Ouvrir</button><button data-m="pin">${n.pinned?"Désépingler":"Épingler"}</button><button data-m="dup">Dupliquer</button><button data-m="copy">Copier le texte</button><div class="sep"></div><button data-m="del" class="danger">Supprimer</button>`;
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + "px"; m.style.top = Math.min(y, innerHeight - r.height - 8) + "px";
  m.addEventListener("click", ev => { const a = ev.target.closest("[data-m]")?.dataset.m; if(!a) return; ev.stopPropagation(); closeMenu();
    if(a==="open") show({kind:"note", id});
    else if(a==="pin") pinNote(id);
    else if(a==="dup") dupNote(id);
    else if(a==="copy"){ navigator.clipboard?.writeText(fullText(n)).then(()=>toast("Texte copié"), ()=>toast("Copie impossible")); }
    else if(a==="del") delNote(id); });
}
$("#side").addEventListener("contextmenu", e => { const it = e.target.closest("[data-nid]"); if(!it) return; e.preventDefault(); openMenu(e.clientX, e.clientY, it.dataset.nid); });
// iPhone : appui long sur une note = même menu
let lpT = null;
$("#side").addEventListener("touchstart", e => { const it = e.target.closest("[data-nid]"); if(!it) return; const t = e.touches[0];
  lpT = setTimeout(() => { lpT = "fired"; openMenu(t.clientX, t.clientY, it.dataset.nid); navigator.vibrate?.(10); }, 550); }, {passive:true});
["touchend","touchmove","touchcancel"].forEach(ev => $("#side").addEventListener(ev, e => { if(lpT==="fired" && ev==="touchend"){ e.preventDefault(); } if(lpT!=="fired") clearTimeout(lpT); lpT = null; }));
document.addEventListener("click", e => { if(!e.target.closest("#ctx")) closeMenu(); });
addEventListener("blur", closeMenu); addEventListener("resize", closeMenu);
document.addEventListener("keydown", e => {
  const mod = e.metaKey || e.ctrlKey, k = e.key, kl = (k||"").toLowerCase();
  const inField = !!e.target.closest?.("textarea, input, [contenteditable=true]");
  if(k==="Escape" && $("#ctx")){ closeMenu(); return; }
  if(mod && kl==="n" && (e.altKey || !e.shiftKey)){ e.preventDefault(); newNote(); setTimeout(()=>$("#text")?.focus(), 30); return; }
  if(mod && kl==="g" && HIT.list.length){ e.preventDefault(); stepHit(e.shiftKey?-1:1); return; }
  if(mod && kl==="f" && !e.shiftKey){ e.preventDefault(); const q=$("#q"); setPane("list"); q.focus(); q.select(); return; }
  if(mod && kl==="l" && e.shiftKey && e.target.id==="text" && !e.target.readOnly){ e.preventDefault(); const t=e.target, v=t.value, p=t.selectionStart, ls=v.lastIndexOf("\n",p-1)+1, m=v.slice(ls).match(/^(\s*)([-*] \[[ xX]\] )?/);
    if(m[2]) t.setRangeText("", ls+m[1].length, ls+m[0].length, "end"); else t.setRangeText("- [ ] ", ls+m[1].length, ls+m[1].length, "end"); t.dispatchEvent(new Event("input")); return; }
  if(mod && kl==="p" && e.shiftKey){ if(S.main.kind==="note" && S.main.id){ e.preventDefault(); commit(); pinNote(S.main.id); } return; }
  if(mod && kl==="d" && !inField){ if(S.main.kind==="note" && S.main.id){ e.preventDefault(); dupNote(S.main.id); } return; }
  if(mod && kl==="z" && !e.shiftKey && !inField && lastDel){ e.preventDefault(); undoDel(); return; }
  if(inField){
    if(k==="Escape" && e.target.id==="q"){ e.target.value=""; S.q=""; renderSide(); markHits(false); e.target.blur(); }
    if(k==="Enter" && e.target.id==="q" && HIT.list.length){ e.preventDefault(); stepHit(e.shiftKey?-1:1); }
    else if(k==="Escape" && e.target.id==="text"){ e.target.blur(); focusItem(S.main.id); }
    return; }
  const item = e.target.closest?.("[data-nid]");
  const onPage = e.target===document.body || !!e.target.closest?.("#page, #bar");
  const cur = item ? item.dataset.nid : (onPage && S.main.kind==="note" ? S.main.id : null);
  if((k==="Backspace" || k==="Delete") && cur && S.notes[cur] && !S.notes[cur]._new){ e.preventDefault(); delNote(cur); return; }
  if(k==="ArrowDown" || k==="ArrowUp"){ const ids = visibleIds(); if(!ids.length) return; let i = ids.indexOf(cur);
    i = i<0 ? 0 : Math.max(0, Math.min(ids.length-1, i + (k==="ArrowDown"?1:-1)));
    e.preventDefault(); if(ids[i]!==S.main.id) show({kind:"note", id:ids[i]}); focusItem(ids[i]); return; }
  if(k==="Enter" && item && S.notes[cur]){ e.preventDefault(); if(S.main.id!==cur) show({kind:"note", id:cur}); const t=$("#text"); if(t){ t.focus(); t.setSelectionRange(t.value.length, t.value.length); } return; }
});

const findByTitle = t => { t = t.split("|")[0].split("#")[0].trim().toLowerCase(); return plainNotes().find(n => (n.title||"").toLowerCase() === t); };

/* ===== Liens entre les notes : #tags, [[liens]], titres cités, noms et mots partagés (comme Obsidian) ===== */
const STOP = new Set(("aussi autre autres avant avec avez avoir avons bien cela celle celles celui cette ceux chez comme comment dans depuis donc dont elle elles encore entre etre être fait faire faut font hors ici leur leurs lors mais même meme mieux moins nous notre nos pour plus peut peux pouvoir puis quand quel quelle quelles quels que qui quoi sans sera serait ses son sont sous suis tout tous toute toutes très tres trop une vers vous votre vos alors après apres assez avait avoir chaque chose choses ceci ainsi jamais rien deja déjà dire dit fois juste mettre peu pas parce pendant point pourquoi quelque quelques sinon soit tant tellement voir vraiment ça cest c'est qu'il qu'on qu'elle jusqu'à jusqu aujourd'hui aujourdhui demain hier matin soir lundi mardi mercredi jeudi vendredi samedi dimanche janvier fevrier février mars avril juin juillet aout août septembre octobre novembre decembre décembre heure heures jour jours semaine mois annee année ans bonjour merci cordialement salut bonne bonnes besoin envoyer avoir aller vais va allons etait était étaient sommes avez fera ferai pourra pourrait doit dois devrait veux veut voulons that this with from have your will what when there their they them about would could should just been were then than into also only some more very other which https http www com html gmail beaucoup deux trois quatre cinq durant moment moments temps date dates page pages titre texte test code prochaine prochain peut-on peut-etre peut-être euros mail mails entree entrée enlever ecrire écrire question questions appel appels nouvelles nouveau nouvelle nouveaux visite chose personne personnes partie premier premiere première dernier derniere dernière faudrait pourrait idee idée idees idées exemple lien liens envoi envoye envoyé semaines rendez-vous merci voila voilà suite debut début eric éric minh cuong castaing filename jpeg jpg png pdf heic source unknown untitled sans-titre email numero numéro telephone téléphone tel demander appeler appeller ieme gros fort haut cote côté lent main les des une est pas sur par aux ces mes tes ont son sans the and for you are not but all can our was has its ses lui leur moi toi oui non ceux elle ils elles vos nos fin bon bien tres afin donc car ici plusieurs autour contre selon toujours souvent ensuite enfin cependant pourtant surtout notamment voici être etc etre dont puisque lorsque chez nouvelle note notes faire fait faites dois devons doivent mettre mis prendre pris donner donne donné voir vu savoir sais sait penser pense trouver trouve passer passe rester reste venir viens vient partir pars arriver arrive tenir tient sujet place cas genre type fois part bout lieu ligne lignes mot mots document documents fichier fichiers dossier dossiers version versions copie projet projets travail travaux équipe equipe prix total compte comptes mon ma ton ta salle saint new adresse sauvegarde mac downloads drive claude prod normalement exister jan ttc mets ferme sud tard petit chacun general generale manière maniere moitié moitie ancien relancer montrer passage forme".split(" ")).map(w=>w.normalize("NFD").replace(/[̀-ͯ]/g,"")));
const fold = w => w.toLowerCase().replace(/’/g,"'").normalize("NFD").replace(/[̀-ͯ]/g,"");
const PART = new Set(["de","du","des","la","le","d'","van","von","di","da","del","y"]);
const isCap = w => /^\p{Lu}/u.test(w);
const cleanRaw = s => s.replace(/!\[[^\]]*\]\(img:[\w-]+\)/g," ").replace(/https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+/g," ").replace(/!\[\[[^\]]*\]\]/g," ");
/* découpe un texte : mots simples (avec la part de majuscules hors début de phrase) et noms de deux ou trois mots */
function wordsOf(raw, withNames){
  const counts = new Map(), caps = new Map(), forms = new Map(), names = new Map(), nforms = new Map();
  let run = [];      // suite de mots à majuscule séparés par un simple espace (particules permises) : un nom composé
  const flush = () => {
    if(withNames && run.length >= 2){
      let ws = run.slice(); while(ws.length && (PART.has(fold(ws[0].w)) || STOP.has(fold(ws[0].w)))) ws.shift();
      while(ws.length && (PART.has(fold(ws[ws.length-1].w)) || STOP.has(fold(ws[ws.length-1].w)))) ws.pop();
      if(ws.length >= 2 && ws.filter(x=>!x.part).length >= 2 && ws.filter(x=>!x.part).length <= 3 && run.filter(x=>!x.part).length <= 3){
        const label = ws.map(x=>x.w).join(" "), f = fold(label);
        names.set(f, (names.get(f)||0)+1); const fm = nforms.get(f) || new Map(); fm.set(label,(fm.get(label)||0)+1); nforms.set(f, fm); }
    }
    run = [];
  };
  let last = 0;
  for(const m of raw.matchAll(/[\p{L}][\p{L}\p{N}'’-]*/gu)){
    const gap = raw.slice(last, m.index); last = m.index + m[0].length;
    const start = m.index === 0 || /([.!?:;…]|\n)[\s\-*>#\d.)\[\]]*$/.test(gap);
    const w = m[0].replace(/^[ldjmnstc]['’]/i,"").replace(/['’-]+$/,"");
    const f = fold(w), cap = isCap(w);
    if(cap && w.length >= 2){ if(run.length && gap === " ") run.push({w, start}); else { flush(); run.push({w, start}); } }
    else if(run.length && gap === " " && PART.has(f)) run.push({w, start:false, part:true});
    else flush();
    if(w.length < 3 || (w.length === 3 && !cap) || STOP.has(f) || /\d/.test(w)) continue;
    counts.set(f, (counts.get(f)||0) + 1);
    if(cap && !start) caps.set(f, (caps.get(f)||0) + 1);
    const fm = forms.get(f) || new Map(); fm.set(w, (fm.get(w)||0)+1); forms.set(f, fm);
  }
  flush();
  return {counts, caps, forms, names, nforms};
}
const best = (fm, name) => [...fm].sort((a,b)=>(name ? isCap(b[0]) - isCap(a[0]) : 0) || b[1]-a[1])[0][0];
let GD = null;
function graphData(){
  const ns = plainNotes();
  const sig = ns.length + ":" + ns.reduce((a,n)=>a + (n.updated||0) % 1e7, 0);
  if(GD && GD.sig === sig) return GD;
  const docs = ns.map(n => {
    const raw0 = fullText(n).replace(/^---\n[\s\S]*?\n---\n?/, m => m.replace(/[:\-\[\],]/g," "));   // garde les tags du front-matter
    const tags = new Set([...raw0.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_\-/]*\p{L}[\p{L}\p{N}_\-/]*)/gu)].map(m=>fold(m[1])));
    const wl = new Set([...raw0.matchAll(/\[\[([^\]|#]+)/g)].map(m=>fold(m[1].trim())));
    const raw = cleanRaw(raw0).replace(/(?:^|[\s(])#[\p{L}\p{N}_\-/]+/gu, " ");
    return {n, id:n.id, title:n.title||"Sans titre", ft:fold(n.title||""), text:fold(raw), tags, wl, ...wordsOf(raw, true)};
  });
  const N = docs.length || 1, df = new Map(), ndf = new Map(), capAll = new Map(), cntAll = new Map();
  docs.forEach(d => { d.counts.forEach((c,w) => { df.set(w,(df.get(w)||0)+1); cntAll.set(w,(cntAll.get(w)||0)+c); });
    d.caps.forEach((c,w) => capAll.set(w,(capAll.get(w)||0)+c)); d.names.forEach((_,k) => ndf.set(k,(ndf.get(k)||0)+1)); });
  const isName = w => (capAll.get(w)||0) >= Math.max(1, .5*(cntAll.get(w)||1));
  const maxDf = Math.max(3, Math.round(N*0.3)), maxNameDf = Math.max(4, Math.round(N*0.45));
  const terms = new Map();   // clé -> {key,label,kind:"tag"|"name"|"word",ids:Set}
  const addTerm = (key, label, kind, id) => { let t = terms.get(key); if(!t) terms.set(key, t = {key, label, kind, tag:kind==="tag", ids:new Set()}); t.ids.add(id); };
  docs.forEach(d => {
    d.tags.forEach(t => addTerm("#"+t, "#"+t, "tag", d.id));
    // noms composés (Marine Relinger, Théâtre du Châtelet…) : gardés dès qu'ils reviennent dans deux notes
    d.names.forEach((_,k) => { const x = ndf.get(k); if(x >= 2 && x <= maxNameDf) addTerm("~"+k, k, "name", d.id); });
    const tot = [...d.counts.values()].reduce((a,b)=>a+b,0) || 1;
    const scored = [...d.counts].filter(([w]) => { const x = df.get(w); return x >= 2 && x <= (isName(w) ? maxNameDf : maxDf); })
      .map(([w,c]) => [w, (c/tot) * Math.log(1 + N/df.get(w)) * (isName(w) ? 2.2 : 1)]).sort((a,b)=>b[1]-a[1]);
    scored.slice(0, 12).forEach(([w]) => addTerm(w, w, isName(w) ? "name" : "word", d.id));
    scored.filter(([w]) => isName(w)).forEach(([w]) => addTerm(w, w, "name", d.id));   // tous les noms propres partagés
  });
  // libellé : la graphie la plus fréquente toutes notes confondues
  terms.forEach(t => { if(t.kind==="tag") return; const all = new Map(); docs.forEach(d => { const fm = t.key[0]==="~" ? d.nforms.get(t.key.slice(1)) : d.forms.get(t.key); if(fm) fm.forEach((c,f)=>all.set(f,(all.get(f)||0)+c)); }); if(all.size) t.label = best(all, t.kind==="name"); });
  [...terms].forEach(([k,t]) => { if(t.ids.size < 2) terms.delete(k); });   // un mot ne relie que s'il touche au moins deux notes
  // un nom simple déjà couvert par un nom composé (Relinger dans Marine Relinger) ne fait pas doublon
  const multi = [...terms.values()].filter(t => t.key[0]==="~");
  [...terms].forEach(([k,t]) => { if(k[0]==="~" || t.kind==="tag") return; if(multi.some(m => m.key.slice(1).split(/[\s-]+/).includes(k) && [...t.ids].every(id=>m.ids.has(id)))) terms.delete(k); });
  // liens entre notes : [[lien]] et titre d'une autre note cité dans le texte
  const titled = docs.filter(d => d.ft.length >= 3 && !/^sans titre|^nouvelle note|^\d[\d\s\-\/.]*$/.test(d.ft) && !STOP.has(d.ft) && d.ft.length <= 60);
  const pairs = new Set();
  docs.forEach(d => {
    titled.forEach(o => { if(o === d) return;
      const re = new RegExp("(^|[^\\p{L}\\p{N}])" + o.ft.replace(/[.*+?^${}()|[\]\\]/g,"\\$&") + "($|[^\\p{L}\\p{N}])", "u");
      if(d.wl.has(o.ft) || re.test(d.text.slice(d.ft.length))) pairs.add(d.id + "\u0001" + o.id); });
  });
  const links = [...pairs].map(p => p.split("\u0001"));
  const byId = new Map(docs.map(d=>[d.id,d]));
  return GD = {sig, docs, byId, terms, links};
}
function noteLinks(id){
  const g = graphData(), out = new Set(), back = new Set();
  g.links.forEach(([a,b]) => { if(a===id) out.add(b); if(b===id) back.add(a); });
  const rank = {tag:0, name:1, word:2};
  const words = [...g.terms.values()].filter(t => t.ids.has(id)).sort((a,b)=>(rank[a.kind]-rank[b.kind]) || (b.ids.size-a.ids.size));
  return {out, back, words};
}

/* sous chaque note : notes liées et mots qui la relient */
function renderLinks(){
  const el = $("#links"), t = $("#text"); if(!el || !t) return;
  const n = S.notes[S.main.id];
  if(!n || n.kind!=="note" || S.main.kind!=="note"){ el.innerHTML = ""; return; }
  const wl = [...new Set([...t.value.matchAll(/\[\[([^\]]+)\]\]/g)].map(m=>m[1]))].map(l=>findByTitle(l)).filter(Boolean);
  const {out, back, words} = noteLinks(n.id);
  wl.forEach(x => out.add(x.id));
  const rel = [...new Set([...out, ...back])].filter(id => id!==n.id && S.notes[id] && !S.notes[id].deleted);
  let h = "";
  if(rel.length) h += `<div class="lk"><span>Notes liées</span>${rel.map(id=>`<button data-open="${esc(id)}">${esc(S.notes[id].title||"Sans titre")}</button>`).join("")}</div>`;
  if(words.length) h += `<div class="lk"><span>Mots</span>${words.slice(0,20).map(w=>`<button class="wd ${w.kind}" data-term="${esc(w.key)}">${esc(w.label)} <i>${w.ids.size}</i></button>`).join("")}</div>`;
  if(rel.length || words.length) h += `<div class="lk"><span></span><button data-act="lgraph">Voir le graphe de cette note</button></div>`;
  el.innerHTML = h;
}

/* ===== Vue Graphe / Nuage ===== */
S.gview = "graph"; S.gterm = null; S.gscope = "notes"; S.gnote = null;
let GF = {note:true, word:true, name:true, tag:true, orph:false, q:""}; try{ Object.assign(GF, JSON.parse(localStorage.getItem("mn.gf")||"{}"), {q:""}); }catch(_){}
const saveGF = () => { try{ localStorage.setItem("mn.gf", JSON.stringify({...GF, q:""})); }catch(_){} };
let GS = null;   // simulation en cours
let AG = null;   // graphe de l'archive Evernote (calculé une fois, gardé sur l'appareil)
const POS = new Map();   // positions gardées d'un affichage à l'autre
const curData = () => S.gscope==="archive" ? AG : graphData();

/* Archive Evernote : mots caractéristiques de chaque note, puis réseau des mots qui reviennent ensemble */
async function archGraph(progress){
  await loadArchive(); const A = S.archive || []; const mod = (await kvGet("archMod")) || String(A.length);
  if(AG && AG.mod === mod) return AG;
  const c = await kvGet("archGraph");
  if(c && c.v === 4 && c.mod === mod){ AG = {mod, archive:true, terms:new Map(c.terms.map(([key,label,ids,kind]) => [key, {key, label, kind, tag:false, ids:new Set(ids)}])), edges:c.edges, n:A.length}; return AG; }
  const N = A.length, df = new Map(), per = new Array(N), forms = new Map(), capAll = new Map(), cntAll = new Map();
  for(let i=0; i<N; i++){
    const n = A[i], raw = cleanRaw(((n.t||"") + "\n" + (n.b||"")).slice(0, 20000));
    const {counts, caps, forms:fm} = wordsOf(raw, false);
    per[i] = counts; counts.forEach((c,w) => { df.set(w, (df.get(w)||0) + 1); cntAll.set(w,(cntAll.get(w)||0)+c); });
    caps.forEach((c,w) => capAll.set(w,(capAll.get(w)||0)+c));
    fm.forEach((m,f) => m.forEach((c,w) => { const k = f + "\u0001" + w; forms.set(k, (forms.get(k)||0) + c); }));
    if(i % 250 === 0){ progress && progress(i/N); await sleep(0); }
  }
  const isName = w => (capAll.get(w)||0) >= Math.max(2, .55*(cntAll.get(w)||1));
  const maxDf = Math.max(5, N*0.06), top = new Array(N), weight = new Map();
  for(let i=0; i<N; i++){
    const counts = per[i]; let tot = 0; counts.forEach(c => tot += c); tot = tot || 1;
    const bestW = [];
    counts.forEach((c,w) => { const x = df.get(w); if(x < 3 || x > maxDf) return; bestW.push([w, (c/tot) * Math.log(N/x) * (isName(w) ? 1.8 : 1)]); });
    bestW.sort((a,b)=>b[1]-a[1]); top[i] = bestW.slice(0, 8).map(x=>x[0]);
    top[i].forEach(w => weight.set(w, (weight.get(w)||0) + 1)); per[i] = null;
  }
  const kept = [...weight].filter(([,c]) => c >= 3).sort((a,b)=>b[1]-a[1]).slice(0, 400).map(x=>x[0]);
  const keep = new Set(kept), terms = new Map(), label = new Map();
  forms.forEach((c,k) => { const [f,w] = k.split("\u0001"); if(!keep.has(f)) return; const b = label.get(f); if(!b || c > b[1]) label.set(f, [w,c]); });
  kept.forEach(w => terms.set(w, {key:w, label:(label.get(w)||[w])[0], kind:isName(w)?"name":"word", tag:false, ids:new Set()}));
  const co = new Map();
  top.forEach((ws, i) => { const k = ws.filter(w => keep.has(w)); k.forEach(w => terms.get(w).ids.add(i));
    for(let a=0; a<k.length; a++) for(let b=a+1; b<k.length; b++){ const key = k[a] < k[b] ? k[a]+"\u0001"+k[b] : k[b]+"\u0001"+k[a]; co.set(key, (co.get(key)||0) + 1); } });
  const byTerm = new Map(); co.forEach((c,key) => { if(c < 2) return; const [a,b] = key.split("\u0001"); [a,b].forEach(t => { if(!byTerm.has(t)) byTerm.set(t, []); byTerm.get(t).push([key,c]); }); });
  const ek = new Set(); byTerm.forEach(list => list.sort((x,y)=>y[1]-x[1]).slice(0, 5).forEach(([key]) => ek.add(key)));
  const edges = [...ek].map(key => { const [a,b] = key.split("\u0001"); return [a, b, co.get(key)]; });
  AG = {mod, archive:true, terms, edges, n:N};
  kvSet("archGraph", {v:4, mod, terms:[...terms.values()].map(t => [t.key, t.label, [...t.ids], t.kind]), edges}).catch(()=>{});
  return AG;
}

/* modèles pour le dessin : nœuds + liens, puis filtres (types, notes isolées, recherche, graphe local) */
function notesModel(g){
  const nodes = [], edges = [];
  g.docs.forEach(d => nodes.push({key:"n:"+d.id, type:"note", id:d.id, label:d.title}));
  g.terms.forEach(t => nodes.push({key:"t:"+t.key, type:"term", term:t.key, label:t.label, kind:t.kind, w:t.ids.size}));
  g.terms.forEach(t => t.ids.forEach(id => edges.push(["n:"+id, "t:"+t.key, 70])));
  g.links.forEach(([a,b]) => edges.push(["n:"+a, "n:"+b, 70]));
  return {nodes, edges};
}
function archModel(ag){
  const nodes = [...ag.terms.values()].map(t => ({key:"t:"+t.key, type:"term", term:t.key, label:t.label, kind:t.kind, w:t.ids.size}));
  const edges = ag.edges.map(([a,b]) => ["t:"+a, "t:"+b, 80]);
  return {nodes, edges};
}
function filterModel(m){
  const typeOk = o => o.type==="note" ? GF.note : GF[o.kind] !== false;
  let keep = new Set(m.nodes.filter(typeOk).map(o=>o.key));
  if(S.gscope==="notes" && S.gnote){   // graphe local : la note, ses mots et les notes voisines
    const adj = new Map(); m.edges.forEach(([a,b]) => { if(!keep.has(a)||!keep.has(b)) return; (adj.get(a)||adj.set(a,[]).get(a)).push(b); (adj.get(b)||adj.set(b,[]).get(b)).push(a); });
    const start = "n:"+S.gnote, seen = new Set([start]); let front = [start];
    for(let d=0; d<2; d++){ const nx = []; front.forEach(k => (adj.get(k)||[]).forEach(j => { if(!seen.has(j)){ seen.add(j); nx.push(j); } })); front = nx; }
    keep = seen;
  }
  const q = sfold(GF.q.trim());
  if(q){ const hitK = new Set(m.nodes.filter(o => keep.has(o.key) && sfold(o.label).includes(q)).map(o=>o.key)); const k2 = new Set(hitK);
    m.edges.forEach(([a,b]) => { if(hitK.has(a) && keep.has(b)) k2.add(b); if(hitK.has(b) && keep.has(a)) k2.add(a); }); keep = k2; }
  let edges = m.edges.filter(([a,b]) => keep.has(a) && keep.has(b));
  if(!GF.orph && !S.gnote){ const deg = new Set(); edges.forEach(([a,b]) => { deg.add(a); deg.add(b); }); keep = new Set([...keep].filter(k => deg.has(k))); }
  return {nodes:m.nodes.filter(o => keep.has(o.key)), edges};
}

async function renderGraph(){
  $("#bar").innerHTML = `${backBtn}<span class="when"></span>`;
  const chip = (attr, val, cur, txt) => `<button class="chip" data-${attr}="${val}" aria-pressed="${cur===val}">${txt}</button>`;
  const leg = (k, txt) => `<button class="chip lg ${k}" data-gf="${k}" aria-pressed="${GF[k]!==false}"><i></i>${txt}</button>`;
  const local = S.gscope==="notes" && S.gnote && S.notes[S.gnote];
  const top = note => `<div class="gtop"><div class="chips">${chip("gscope","notes",S.gscope,"Mes notes")}${chip("gscope","archive",S.gscope,"Archive Evernote")}</div><div class="chips">${chip("gview","graph",S.gview,"Graphe")}${chip("gview","cloud",S.gview,"Nuage de mots")}</div>${local?`<button class="chip" data-act="glocalx" aria-pressed="true">Note : ${esc(S.notes[S.gnote].title||"Sans titre")} ×</button>`:""}<span class="gnote">${note}</span></div>
    <div class="gtop">${S.gscope==="notes"?leg("note","Notes"):""}${leg("name","Noms")}${leg("word","Mots")}${S.gscope==="notes"?leg("tag","#tags"):""}${S.gscope==="notes"&&!local?`<button class="chip" data-gf="orph" aria-pressed="${!!GF.orph}">Notes isolées</button>`:""}<input class="gq" id="gq" type="search" placeholder="Filtrer…" value="${esc(GF.q)}"></div>`;
  if(S.gscope==="archive" && !(AG && AG.mod === ((await kvGet("archMod")) || String((S.archive||[]).length)) )){
    stopGraph();
    $("#page").innerHTML = top("") + `<div class="empty" id="gwait">Lecture de l'archive Evernote…</div>`;
    await loadArchive();
    if(!S.archive.length){ $("#gwait").innerHTML = `L'archive Evernote n'est pas encore sur cet appareil.`; return; }
    await archGraph(f => { const w = $("#gwait"); if(w) w.textContent = `Lecture de l'archive Evernote… ${Math.round(f*100)} %`; });
    if(S.main.kind !== "graph" || S.gscope !== "archive") return;
  }
  const D = curData();
  const nNames = [...D.terms.values()].filter(t=>t.kind==="name").length;
  const info = S.gscope==="archive" ? `${D.n} notes · ${D.terms.size} mots dont ${nNames} noms · ${D.edges.length} liens` : `${D.docs.length} notes · ${D.terms.size} mots dont ${nNames} noms · ${D.links.length} liens directs`;
  $("#page").innerHTML = top(info) + (S.gview==="graph" ? `<div class="gwrap"><canvas id="gcv"></canvas><div class="gzoom"><button data-gz="1" aria-label="Zoomer">+</button><button data-gz="-1" aria-label="Dézoomer">−</button><button data-gz="0" aria-label="Recentrer">⤢</button></div></div>` : `<div class="cloud" id="cloud"></div>`) + `<div id="gpanel"></div>`;
  const gq = $("#gq"); gq.addEventListener("input", () => { clearTimeout(gq._t); gq._t = setTimeout(() => { GF.q = gq.value; if(S.gview==="graph") startGraph(filterModel(S.gscope==="archive" ? archModel(D) : notesModel(D))); else renderCloud(D); }, 200); });
  if(S.gview==="graph") startGraph(filterModel(S.gscope==="archive" ? archModel(D) : notesModel(D))); else { stopGraph(); renderCloud(D); }
  renderGPanel();
}
function renderCloud(D){
  const q = sfold(GF.q.trim());
  const ts = [...D.terms.values()].filter(t => GF[t.kind] !== false && (!q || sfold(t.label).includes(q)));
  if(!ts.length){ $("#cloud").innerHTML = `<div class="empty">Pas de mot à montrer.</div>`; return; }
  const mx = Math.max(...ts.map(t=>t.ids.size)), mn = Math.min(...ts.map(t=>t.ids.size));
  ts.sort((a,b)=>a.label.localeCompare(b.label,"fr",{sensitivity:"base"}));
  $("#cloud").innerHTML = ts.map(t => { const r = mx>mn ? (t.ids.size-mn)/(mx-mn) : .5;
    return `<button class="cw ${t.kind} ${S.gterm===t.key?"on":""}" data-term="${esc(t.key)}" style="font-size:${(13+Math.sqrt(r)*22).toFixed(1)}px;opacity:${(.6+r*.4).toFixed(2)}">${esc(t.label)}</button>`; }).join(" ");
}
function renderGPanel(){
  const p = $("#gpanel"); if(!p) return;
  const D = curData(), t = D && S.gterm && D.terms.get(S.gterm);
  if(!t){ p.innerHTML = `<div class="hint">${S.gview==="graph" ? (S.gscope==="archive" ? "Chaque point est un mot ou un nom qui revient dans tes notes Evernote ; deux points sont reliés quand ils reviennent souvent ensemble. Touche un point pour voir ses notes." : "Points gris : tes notes. Points de couleur : les noms, les mots et les #tags qui les relient. Survole ou touche un point pour voir ses voisins, touche une note pour l'ouvrir.") + " Glisse pour te déplacer, pince ou molette pour zoomer : les titres apparaissent en zoomant." : "Plus un mot est gros, plus il relie de notes. Touche un mot pour voir ses notes."}</div>`; return; }
  if(S.gscope==="archive"){
    const A = S.archive || [], ids = [...t.ids].filter(i=>A[i]).sort((a,b)=>(A[b].u||0)-(A[a].u||0));
    p.innerHTML = `<h3>${esc(t.label)} <span>${ids.length} notes Evernote</span></h3>` + ids.slice(0,200).map(i=>{ const n=A[i]; return `<button class="arow" data-aid="${i}"><div class="t">${esc(n.t||"Sans titre")}</div><div class="s">${esc(fmtShort(n.u))} · ${esc(n.f||"")} — ${esc((n.b||"").replace(/\s+/g," ").slice(0,100))}</div></button>`; }).join("");
    return;
  }
  const ids = [...t.ids].filter(id=>S.notes[id]).sort((a,b)=>S.notes[b].updated-S.notes[a].updated);
  p.innerHTML = `<h3>${esc(t.label)} <span>${ids.length} notes</span></h3>` + ids.map(id=>{ const n=S.notes[id]; return `<button class="arow" data-open="${esc(id)}"><div class="t">${esc(n.title||"Sans titre")}</div><div class="s">${esc(fmtShort(n.updated))} — ${esc(snippet(n))}</div></button>`; }).join("");
}
function stopGraph(){ if(GS){ cancelAnimationFrame(GS.raf); GS.ro && GS.ro.disconnect(); GS.nodes.forEach(o => POS.set(o.key, [o.x, o.y])); GS = null; } }
function startGraph(model){
  stopGraph();
  const cv = $("#gcv"); if(!cv) return; const ctx = cv.getContext("2d");
  const nodes = [], idx = new Map(); let known = 0;
  model.nodes.forEach(o => { o = {...o}; const p = POS.get(o.key); if(p){ o.x = p[0]; o.y = p[1]; known++; } else { o.x = (Math.random()-.5)*500; o.y = (Math.random()-.5)*500; }
    o.vx = 0; o.vy = 0; o.nb = new Set(); o.fa = 1; o.la = 0; idx.set(o.key, nodes.length); nodes.push(o); });
  const edges = [];
  model.edges.forEach(([a,b,len]) => { const i=idx.get(a), j=idx.get(b); if(i==null||j==null||i===j) return; edges.push([i,j,len]); nodes[i].nb.add(j); nodes[j].nb.add(i); });
  const maxW = Math.max(1, ...nodes.filter(o=>o.type==="term").map(o=>o.w)), maxD = Math.max(1, ...nodes.map(o=>o.nb.size));
  nodes.forEach(o => { o.rel = o.type==="term" ? o.w/maxW : o.nb.size/maxD; o.r = o.type==="term" ? 3.2 + Math.sqrt(o.rel)*8 : 3 + Math.min(9, Math.sqrt(o.nb.size)*1.5); });
  const st = GS = {nodes, edges, view:{x:0,y:0,k:1}, alpha:1, hover:-1, drag:null, raf:0, ptrs:new Map(), dirty:true};
  const tick = () => {
    const n = nodes.length, a = st.alpha;
    for(let i=0;i<n;i++){ const p=nodes[i]; for(let j=i+1;j<n;j++){ const q=nodes[j]; let dx=p.x-q.x, dy=p.y-q.y, d2=dx*dx+dy*dy||.01; if(d2>360000) continue; const f=2600*a/d2; dx*=f; dy*=f; p.vx+=dx; p.vy+=dy; q.vx-=dx; q.vy-=dy; } }
    for(const [i,j,len] of edges){ const p=nodes[i], q=nodes[j]; const dx=q.x-p.x, dy=q.y-p.y, d=Math.sqrt(dx*dx+dy*dy)||.01, f=(d-len)/d*.05*a; p.vx+=dx*f; p.vy+=dy*f; q.vx-=dx*f; q.vy-=dy*f; }
    for(const p of nodes){ p.vx -= p.x*.006*a; p.vy -= p.y*.006*a; if(p===st.drag) { p.vx=p.vy=0; continue; } p.vx*=.6; p.vy*=.6; p.x+=p.vx; p.y+=p.vy; }
  };
  const pre = known > nodes.length*.8 ? 30 : 260; st.alpha = known > nodes.length*.8 ? .3 : 1;
  for(let i=0;i<pre;i++){ tick(); st.alpha = Math.max(.08, st.alpha*.985); }
  const css = () => { const s = getComputedStyle(document.documentElement); return k => s.getPropertyValue(k).trim(); };
  const size = () => { const r = cv.getBoundingClientRect(), dpr = devicePixelRatio||1; cv.width = r.width*dpr; cv.height = r.height*dpr; st.W=r.width; st.H=r.height; st.dpr=dpr; st.dirty = true; };
  const fit = (only) => { const q = (arr,f) => { const v=[...arr].sort((a,b)=>a-b); return v[Math.max(0,Math.min(v.length-1,Math.round(f*(v.length-1))))]; }; const pts = only || nodes; const xs=pts.map(p=>p.x), ys=pts.map(p=>p.y); if(!xs.length) return; const lo = only ? 0 : .03, x0=q(xs,lo),x1=q(xs,1-lo),y0=q(ys,lo),y1=q(ys,1-lo);
    const k = Math.min(st.W/((x1-x0)||1), st.H/((y1-y0)||1))*(only?.7:.88); st.view.k = Math.max(.12, Math.min(only?1.6:2, k)); st.view.x = st.W/2 - (x0+x1)/2*st.view.k; st.view.y = st.H/2 - (y0+y1)/2*st.view.k; st.dirty = true; };
  const place = () => { const f = S.gterm && idx.has("t:"+S.gterm) ? idx.get("t:"+S.gterm) : (S.gnote && idx.has("n:"+S.gnote) && nodes.length > 40 ? idx.get("n:"+S.gnote) : -1);
    if(f >= 0) fit([nodes[f], ...[...nodes[f].nb].map(j=>nodes[j])]); else fit(); };
  size(); place();
  st.ro = new ResizeObserver(() => { size(); if(!st.touched) place(); }); st.ro.observe(cv);
  const sel = () => S.gterm ? idx.get("t:"+S.gterm) ?? -1 : (S.gnote ? idx.get("n:"+S.gnote) ?? -1 : -1);
  const colorOf = (C, p) => p.type==="note" ? C("--g-note") : C("--g-"+(p.kind||"word"));
  const draw = () => {
    const C = css(), v = st.view; ctx.setTransform(st.dpr,0,0,st.dpr,0,0); ctx.clearRect(0,0,st.W,st.H);
    ctx.translate(v.x, v.y); ctx.scale(v.k, v.k);
    const focus = st.hover >= 0 ? st.hover : sel(); const near = focus >= 0 ? nodes[focus].nb : null;
    const on = i => focus < 0 || i === focus || near.has(i);
    let moving = false;
    nodes.forEach((p,i) => { const t = on(i) ? 1 : .12; if(Math.abs(p.fa - t) > .01){ p.fa += (t - p.fa)*.22; moving = true; } else p.fa = t; });
    const rs = Math.pow(Math.max(1, 1/v.k), .7);
    ctx.lineWidth = 1/v.k;
    const lc = C("--g-line"), ac = C("--accent");
    for(const [i,j] of edges){ const hl = focus>=0 && (i===focus||j===focus); ctx.strokeStyle = hl ? ac : lc; ctx.globalAlpha = hl ? .95 : Math.min(nodes[i].fa, nodes[j].fa) * .8; ctx.lineWidth = (hl ? 1.6 : 1)/v.k; ctx.beginPath(); ctx.moveTo(nodes[i].x,nodes[i].y); ctx.lineTo(nodes[j].x,nodes[j].y); ctx.stroke(); }
    nodes.forEach((p,i) => { ctx.globalAlpha = p.fa; ctx.fillStyle = i===focus && p.type==="note" ? ac : colorOf(C, p);
      ctx.beginPath(); ctx.arc(p.x,p.y,p.r*rs*(i===focus?1.25:1),0,7); ctx.fill(); });
    // titres : comme dans Obsidian, ils apparaissent en zoomant (les gros points d'abord), et toujours autour du point survolé
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const small = st.W < 600;
    nodes.forEach((p,i) => {
      let t;
      if(focus >= 0 && on(i)) t = 1;
      else if(focus >= 0) t = 0;
      else { const thr = (p.type==="term" ? (small ? .85 : .7) - p.rel*1.5 : (small ? 1.4 : 1.1) - p.rel*.8); t = Math.max(0, Math.min(1, (v.k - thr)/.3)); }
      if(Math.abs(p.la - t) > .01){ p.la += (t - p.la)*.22; moving = true; } else p.la = t;
      if(p.la < .03) return;
      ctx.globalAlpha = p.la * (p.fa > .5 ? 1 : .3);
      const fs = (p.type==="term" ? 11 + p.rel*7 : 10.5 + p.rel*2) / Math.min(Math.max(v.k,.22), 1.5);
      ctx.font = `${p.type==="term" ? 600 : 400} ${fs}px -apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif`;
      ctx.fillStyle = p.type==="term" ? C("--ink") : C("--mute"); if(i===focus) ctx.fillStyle = C("--ink");
      ctx.fillText(p.label.length>36 ? p.label.slice(0,34)+"…" : p.label, p.x, p.y+p.r*rs+3/v.k); });
    ctx.globalAlpha = 1;
    return moving;
  };
  const loop = () => { let busy = false; if(st.alpha > .015 || st.drag){ tick(); st.alpha *= .985; busy = true; st.dirty = true; }
    if(st.dirty){ st.dirty = draw(); } st.raf = requestAnimationFrame(loop); };
  loop();
  const world = (cx, cy) => [(cx - st.view.x)/st.view.k, (cy - st.view.y)/st.view.k];
  const hit = (cx, cy) => { const [x,y] = world(cx,cy); let bi=-1, bd=1e9; nodes.forEach((p,i)=>{ const d=Math.hypot(p.x-x,p.y-y); if(d < p.r*Math.pow(Math.max(1,1/st.view.k),.7)+8/st.view.k && d<bd){ bd=d; bi=i; } }); return bi; };
  const pos = e => { const r = cv.getBoundingClientRect(); return [e.clientX-r.left, e.clientY-r.top]; };
  const zoomAt = (cx, cy, k) => { const k0 = st.view.k; k = Math.max(.1, Math.min(6, k)); st.view.x = cx-(cx-st.view.x)*k/k0; st.view.y = cy-(cy-st.view.y)*k/k0; st.view.k = k; st.dirty = true; };
  st.zoom = d => { st.touched = true; if(!d){ st.touched = false; place(); return; } zoomAt(st.W/2, st.H/2, st.view.k * (d>0 ? 1.4 : 1/1.4)); };
  cv.addEventListener("pointerdown", e => { st.touched = true; cv.setPointerCapture(e.pointerId); const [cx,cy]=pos(e); st.ptrs.set(e.pointerId,[cx,cy]);
    if(st.ptrs.size===2){ st.drag=null; st.pan=null; const [a,b]=[...st.ptrs.values()]; st.pinch={d:Math.hypot(a[0]-b[0],a[1]-b[1]), k:st.view.k, mx:(a[0]+b[0])/2, my:(a[1]+b[1])/2, vx:st.view.x, vy:st.view.y}; return; }
    const i = hit(cx,cy); st.down={cx,cy,i,moved:false};
    if(i>=0){ st.drag = nodes[i]; if(e.pointerType!=="mouse"){ st.hover = i; st.dirty = true; } } else st.pan = {cx,cy,x:st.view.x,y:st.view.y}; });
  cv.addEventListener("pointermove", e => { const [cx,cy]=pos(e);
    if(st.ptrs.has(e.pointerId)) st.ptrs.set(e.pointerId,[cx,cy]);
    if(st.pinch && st.ptrs.size===2){ const [a,b]=[...st.ptrs.values()], d=Math.hypot(a[0]-b[0],a[1]-b[1]), k=Math.max(.1,Math.min(6,st.pinch.k*d/st.pinch.d)), P=st.pinch;
      st.view.k=k; st.view.x=P.mx-(P.mx-P.vx)*k/P.k; st.view.y=P.my-(P.my-P.vy)*k/P.k; st.dirty = true; return; }
    if(st.down && Math.hypot(cx-st.down.cx, cy-st.down.cy) > 4) st.down.moved = true;
    if(st.drag && st.down && st.down.moved){ const [x,y]=world(cx,cy); st.drag.x=x; st.drag.y=y; st.alpha=Math.max(st.alpha,.25); return; }
    if(st.pan){ st.view.x = st.pan.x + cx-st.pan.cx; st.view.y = st.pan.y + cy-st.pan.cy; st.dirty = true; return; }
    if(e.pointerType==="mouse"){ const h=hit(cx,cy); if(h!==st.hover){ st.hover=h; st.dirty = true; cv.style.cursor = h>=0 ? "pointer" : "grab"; } } });
  const up = e => { st.ptrs.delete(e.pointerId); if(st.ptrs.size<2) st.pinch=null;
    const d = st.down; st.down=null; st.drag=null; st.pan=null; if(e.pointerType!=="mouse"){ st.hover = -1; st.dirty = true; }
    if(!d || d.moved || e.type==="pointercancel") return;
    if(d.i<0){ if(S.gterm){ S.gterm=null; renderGPanel(); st.dirty = true; } return; }
    const p = nodes[d.i]; if(p.type==="note"){ show({kind:"note", id:p.id}); return; }
    S.gterm = S.gterm===p.term ? null : p.term; renderGPanel(); st.dirty = true; };
  cv.addEventListener("pointerup", up); cv.addEventListener("pointercancel", up);
  cv.addEventListener("pointerleave", () => { if(st.hover>=0){ st.hover=-1; st.dirty = true; } });
  cv.addEventListener("wheel", e => { e.preventDefault(); st.touched = true; const [cx,cy]=pos(e); zoomAt(cx, cy, st.view.k*Math.exp(-e.deltaY*(e.ctrlKey?.01:.0015))); }, {passive:false});
  st.focusTerm = () => { st.touched = false; place(); st.dirty = true; };
}
function openTerm(key){ S.gterm = key; if(S.main.kind==="graph"){ if(S.gview==="cloud") renderCloud(curData()); renderGPanel(); GS && GS.focusTerm && GS.focusTerm(key); } else { S.gscope = "notes"; S.gnote = null; show({kind:"graph"}); } }
function openLocalGraph(id){ commit(); S.gscope = "notes"; S.gview = "graph"; S.gnote = id; S.gterm = null; GF.q = ""; show({kind:"graph"}); }

$("#bar").addEventListener("click", e => {
  const b = e.target.closest("[data-act]"); if(!b) return; const a = b.dataset.act;
  if(a==="back"){ leaveNote(); if(S.main.kind==="anote"){ S.main={kind:S.main.from==="graph"?"graph":"archive"}; renderMain(); } else { renderSide(); setPane("list"); } return; }
  if(a==="new"){ newNote(); return; }
  if(a==="tograph"){ show({kind:"graph"}); return; }
  if(a==="pin"){ commit(); const n=S.notes[S.main.id]; if(!n || n._new){ toast("Écris d'abord quelque chose"); return; } n.pinned=!n.pinned; save(n); renderMain(); renderSide(); return; }
  if(a==="del"){ delNote(S.main.id); return; }
  if(a==="photo"){ const n=S.notes[S.main.id], t=$("#text"); if(n && n._new && t && !t.value.trim()){ t.value = "Photo\n"; dirty = true; commit(); } $("#imgIn").click(); return; }
  if(a==="keep"){ const x=S.archive[S.main.idx]; const n={id:uid("n"), kind:"note", title:x.t||"", body:x.b||"", pinned:false, created:x.u||Date.now(), updated:Date.now()};
    save(n); toast("Copiée dans tes notes"); S.main={kind:"note", id:n.id}; renderMain(); renderSide(); }
});
$("#page").addEventListener("click", e => {
  const o = e.target.closest("[data-open]"); if(o){ show({kind:"note", id:o.dataset.open}); return; }
  const tm = e.target.closest("[data-term]"); if(tm){ openTerm(tm.dataset.term); return; }
  const gv = e.target.closest("[data-gview]"); if(gv){ S.gview = gv.dataset.gview; renderGraph(); return; }
  const gsc = e.target.closest("[data-gscope]"); if(gsc){ if(S.gscope!==gsc.dataset.gscope){ S.gscope = gsc.dataset.gscope; S.gterm = null; } renderGraph(); return; }
  const tre = e.target.closest("[data-trestore]"); if(tre){ restoreTrash(+tre.dataset.trestore); return; }
  const trd = e.target.closest("[data-tdrop]"); if(trd){ dropTrash(+trd.dataset.tdrop); return; }
  const im = e.target.closest(".gal img"); if(im){ im.classList.toggle("big"); return; }
  const gf = e.target.closest("[data-gf]"); if(gf){ const k=gf.dataset.gf; GF[k] = k==="orph" ? !GF.orph : GF[k]===false; saveGF(); renderGraph(); return; }
  const gz = e.target.closest("[data-gz]"); if(gz){ GS && GS.zoom && GS.zoom(+gz.dataset.gz); return; }
  const ga = e.target.closest("[data-act]")?.dataset.act;
  if(ga==="lgraph"){ openLocalGraph(S.main.id); return; }
  if(ga==="glocalx"){ S.gnote = null; renderGraph(); return; }
  const tr = e.target.closest("[data-ti]");
  if(tr){ const i=+tr.dataset.ti, a=e.target.closest("[data-act]")?.dataset.act, l=parseTodos(todoNote().body), t=l.find(x=>x.i===i); if(!t) return;
    if(a==="toggle"){ t.done=!t.done; setTodos(l); renderMain(); }
    else if(a==="tdel"){ setTodos(l.filter(x=>x!==t)); renderMain(); }
    return; }
  const a = e.target.closest("[data-act]")?.dataset.act;
  if(a==="import"){ $("#fileIn").click(); return; }
  if(a==="syncnow"){ syncErr=""; sync().then(() => S.main.kind==="etat" && renderEtat()); renderEtat(); return; }
  if(a==="repair"){ forceFull = true; syncing = false; localStorage.removeItem("mn.archTry"); toast("Réparation : je reprends tout du Drive…", null, null, 4000); sync().then(() => { if(S.main.kind==="etat") renderEtat(); renderSide(); toast(syncErr ? "Pas réussi : " + syncErrMsg : "Réparé : tout est repris du Drive"); }); return; }
  if(a==="amore"){ S.archShow += 300; renderArchive(); return; }
  const af = e.target.closest("[data-afolder]"); if(af){ S.afolder=af.dataset.afolder; S.archShow=150; renderArchive(); return; }
  const ar = e.target.closest("[data-aid]"); if(ar){ S.main={kind:"anote", idx:+ar.dataset.aid, from:S.main.kind==="graph"?"graph":null}; renderMain(); $(".page").scrollTop=0; }
});
$("#page").addEventListener("focusout", e => {
  if(e.target.dataset && e.target.dataset.act==="edit"){ const i=+e.target.closest("[data-ti]").dataset.ti, l=parseTodos(todoNote().body), t=l.find(x=>x.i===i), v=e.target.innerText.trim();
    if(!t) return; if(!v) setTodos(l.filter(x=>x!==t)); else if(v!==t.text){ t.text=v; setTodos(l); } }
});
$("#page").addEventListener("keydown", e => { if(e.target.dataset && e.target.dataset.act==="edit" && e.key==="Enter"){ e.preventDefault(); e.target.blur(); } });
addEventListener("keydown", e => { if((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==="n"){ e.preventDefault(); newNote(); } });
addEventListener("pagehide", () => commit());
document.addEventListener("visibilitychange", () => { if(document.hidden){ commit(); syncSoon(0); } else syncSoon(500); });

/* ===== Archive Evernote (sur l'appareil seulement) ===== */
async function loadArchive(){ if(S.archive) return; S.archive = (await kvGet("archive")) || []; S.archCount = S.archive.length; }
function archMatches(q, folder){ q=sfold((q||"").trim());
  return (S.archive||[]).map((n,i)=>[n,i]).filter(([n]) => (!folder || (n.f||"").split(" / ")[0]===folder) && (!q || (n._l || (n._l=sfold(n.t+"\n"+n.b+"\n"+n.f))).includes(q))); }
async function renderArchive(){
  await loadArchive(); const page = $("#page");
  if(!S.archive.length){ page.innerHTML = `<h2>Archive Evernote</h2><div class="empty">Pas encore sur cet appareil.<br><br><button class="pill primary" data-act="import">Importer le fichier de notes</button></div>`; return; }
  const folders = [...new Set(S.archive.map(n=>(n.f||"").split(" / ")[0]).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"fr"));
  const m = archMatches("", S.afolder);
  page.innerHTML = `<h2>Archive Evernote</h2><div class="chips"><button class="chip" data-afolder="" aria-pressed="${!S.afolder}">Tout</button>${folders.map(f=>`<button class="chip" data-afolder="${esc(f)}" aria-pressed="${S.afolder===f}">${esc(f)}</button>`).join("")}</div>` +
    m.slice(0,S.archShow).map(([n,i])=>`<button class="arow" data-aid="${i}"><div class="t">${esc(n.t||"Sans titre")}</div><div class="s">${esc(fmtShort(n.u))} · ${esc(n.f||"")} — ${esc((n.b||"").replace(/\s+/g," ").slice(0,100))}</div></button>`).join("") +
    (m.length>S.archShow ? `<div class="hint"><button class="pill" data-act="amore">Afficher plus (${m.length-S.archShow})</button></div>` : "") +
    `<div class="hint">Pour chercher dans l'archive, utilise la recherche à gauche.</div>`;
}

/* ===== Import d'un fichier préparé (notes + codes + à faire + archive) ===== */
$("#imgIn").addEventListener("change", e => { const fs = [...e.target.files]; e.target.value = ""; if(fs.length) addImages(fs); });
$("#fileIn").addEventListener("change", async e => {
  const f = e.target.files[0]; e.target.value = ""; if(!f) return;
  status("Lecture du fichier…", "off");
  let d; try{ d = JSON.parse(await f.text()); }catch(_){ toast("Fichier illisible"); setStatus(); return; }
  const have = new Set(live().map(n => n.src).filter(Boolean)), add = [];
  const already = plainNotes().length > 0;   // carnet déjà rempli (par le Drive) : on ne prend que l'archive
  for(const x of (already ? [] : (d.notes||[]))){ if(have.has(x.src)) continue;
    add.push({id:uid("n"), kind:"note", title:x.title, body:x.body||"", pinned:!!x.pinned, created:x.created||Date.now(), updated:x.updated||Date.now(), src:x.src, dirty:true}); }
  if(d.codes){ const c = special("codes","Codes"); if(!c.body.trim()){ c.body = d.codes; c.updated = Date.now(); c.dirty = true; add.push(c); } }
  if(d.todo){ const t = todoNote(); if(!t.body.trim()){ t.body = d.todo; t.updated = Date.now(); t.dirty = true; add.push(t); } }
  for(const n of add) S.notes[n.id] = n;
  await dbPutMany(add);
  if(d.archive && d.archive.length){ S.archive = d.archive; S.archCount = d.archive.length; await kvSet("archive", d.archive); kvSet("archCount", d.archive.length).catch(()=>{}); await kvSet("archMod", "local"); syncSoon(1000); }
  toast(`${add.length} notes ajoutées${d.archive?` · archive : ${d.archive.length}`:""}`);
  renderSide(); renderMain(); setStatus(); scheduleSync();
});

/* ===== Synchronisation Google Drive (via le relais Apps Script : jamais de reconnexion) ===== */
let archErr = "", syncStart = 0, forceFull = false;
let syncErrMsg = "", syncing = false, syncT = null, lastSync = 0, syncErr = "";
(function readKey(){                       // lien d'installation : …/notes/#cle=XXXX (une fois par appareil)
  const m = location.hash.match(/cle=([\w-]+)/);
  if(m){ try{ localStorage.setItem("mn.key", m[1]); }catch(_){} history.replaceState(null, "", location.pathname); }
})();
const relayKey = () => localStorage.getItem("mn.key") || "";
const linked = () => !!(CONFIG.API && relayKey());
async function call(op, data={}){
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), op.startsWith("archive") ? 120000 : 45000);
  let r; try{ r = await fetch(CONFIG.API, {method:"POST", headers:{"Content-Type":"text/plain;charset=utf-8"}, body:JSON.stringify({...data, op, key:relayKey()}), signal:ctl.signal}); }
  catch(e){ throw new Error(e.name==="AbortError" ? "délai dépassé" : "réseau"); } finally { clearTimeout(tm); }
  if(!r.ok) throw new Error("http "+r.status);
  const j = await r.json();
  if(j.error) throw new Error(j.error);
  return j;
}
const safeName = t => (t||"Sans titre").replace(/[\/\\:*?"<>|]/g," ").replace(/\s+/g," ").trim().slice(0,100) || "Sans titre";
const fileName = n => n.kind==="codes" ? "Codes.md" : n.kind==="todo" ? "À faire.md" : n.kind==="img" ? "_photo " + n.id + ".md" : safeName(n.title) + ".md";
const toItem = n => ({id:n.driveId||null, name:fileName(n), content: n.kind==="note" ? fullText(n) : (n.body||""), properties:{mnid:n.id, kind:n.kind, pinned:n.pinned?"1":"0", created:String(n.created||0)}});
function fromDrive(f){
  const pr = f.properties||{}, text = f.content||"";
  const kind = pr.kind || (f.name==="Codes.md"?"codes":f.name==="À faire.md"?"todo":"note");
  const n = {id: pr.mnid || uid("n"), kind, pinned: pr.pinned==="1", created: +pr.created || Date.parse(f.modifiedTime), updated: Date.parse(f.modifiedTime), driveId:f.id, driveMod:f.modifiedTime, dirty:false};
  if(kind==="note"){ const i=text.indexOf("\n"); n.title=(i<0?text:text.slice(0,i)).trim().replace(/^#+\s*/,"") || f.name.replace(/\.md$/,""); n.body=i<0?"":text.slice(i+1); }
  else { n.title = kind==="codes"?"Codes":kind==="img"?"Photo":"À faire"; n.body = text; }
  return n;
}
/* L'archive Evernote : un seul fichier sur le Drive, chargé une fois par appareil */
async function syncArchive(remote){
  const mod = await kvGet("archMod");
  if(remote && mod !== "local" && mod === remote.modifiedTime) return;
  if(remote && mod !== "local"){
    status("Réception de l'archive Evernote…", "off");
    const r = await call("archive-get"); let a = null; try{ a = JSON.parse(r.content||"null"); }catch(_){}
    if(Array.isArray(a)){ await kvSet("archive", a); await kvSet("archMod", r.modifiedTime); kvSet("archCount", a.length).catch(()=>{}); S.archive = null; S.archCount = a.length; renderSide(); if(S.main.kind==="archive") renderMain(); }
    return;
  }
  const a = (await kvGet("archive")) || [];
  if(!a.length || (!remote && mod && mod !== "local")) return;
  status("Envoi de l'archive Evernote…", "off");
  const r = await call("archive-put", {content: JSON.stringify(a)});
  if(r.modifiedTime) await kvSet("archMod", r.modifiedTime);
}
async function sync(){
  if(syncing && Date.now() - syncStart > 180e3) syncing = false;
  if(syncing || !navigator.onLine || !linked()){ setStatus(); return; }
  syncing = true; syncStart = Date.now(); setStatus();
  let again = false;   // une note a changé pendant son envoi : on repasse juste après
  try{
    // une fois : renvoyer toutes les notes pour que le relais connaisse leurs réglages (épinglée, type…)
    if(!(await kvGet("relay1"))){ Object.values(S.notes).forEach(n => { if(n.driveId && !n.deleted) n.dirty = true; }); await kvSet("relay1", 1); }
    // 1. ce qui a changé dans le Drive
    const known = {}; if(!forceFull) Object.values(S.notes).forEach(n => { if(n.driveId && n.driveMod) known[n.driveId] = n.driveMod; });
    if(forceFull) Object.values(S.notes).forEach(n => { if(!n.dirty) n.driveMod = null; });
    const res = await call("pull", {known});
    const ids = new Set(res.ids||[]);
    const byDrive = {}; Object.values(S.notes).forEach(n => { if(n.driveId) byDrive[n.driveId]=n; });
    const changed = [];
    for(const f of (res.files||[])){
      const pr = f.properties||{};
      let local = byDrive[f.id] || (pr.mnid && S.notes[pr.mnid]);
      const kind = pr.kind || (f.name==="Codes.md"?"codes":f.name==="À faire.md"?"todo":"note");
      if(!local && kind!=="note") local = live().find(n=>n.kind===kind && !n.driveId);
      if(local && local.driveMod === f.modifiedTime) continue;
      const remote = fromDrive(f);
      if(local && !pr.kind){ remote.pinned = !!local.pinned; remote.created = local.created || remote.created; }
      // Codes / À faire encore vides ici : on prend simplement la version du Drive, jamais de conflit
      if(local && local.kind!=="note" && !(local.body||"").trim()) local.dirty = false;
      if(local && local.dirty){
        if(local.deleted) continue;
        if(fullText(local)===fullText(remote) || (local.kind!=="note" && local.body===remote.body)){ local.driveId=f.id; local.driveMod=f.modifiedTime; changed.push(local); continue; }
        const copy = {...remote, id:uid("n"), driveId:null, driveMod:null, kind:"note", title:(remote.title||"Note")+" (version du Drive)", dirty:true};
        if(remote.kind!=="note") copy.body = remote.body;
        S.notes[copy.id]=copy; changed.push(copy);
        local.driveId=f.id; local.driveMod=f.modifiedTime; changed.push(local); continue;
      }
      if(local){ remote.id = local.id; remote.src = local.src; }
      S.notes[remote.id] = remote; changed.push(remote);
    }
    // supprimées dans le Drive
    for(const n of Object.values(S.notes)) if(n.driveId && !ids.has(n.driveId) && !n.dirty){ delete S.notes[n.id]; dbDel(n.id); changed.push(null); }
    const keep = changed.filter(Boolean);
    if(keep.length) await dbPutMany(keep.map(n=>{ const c={...n}; delete c._new; return c; }));
    // 2. envoyer ce qui a changé ici (par paquets)
    const out = Object.values(S.notes).filter(n => n.dirty && !n._new);
    for(let i=0; i<out.length; i+=25){
      const part = out.slice(i, i+25);
      if(out.length>25) status(`Envoi vers le Drive… ${i}/${out.length}`, "off");
      const items = part.map(n => n.deleted ? {trash:true, id:n.driveId} : toItem(n)), sent = items.map(x => JSON.stringify(x));
      const r = await call("push", {items});
      for(let j=0; j<part.length; j++){ const n = part[j], x = (r.results||[])[j]; if(!x || !x.ok) continue;
        // on compare la note à ce qui est vraiment parti : écrite, supprimée ou rétablie pendant l'envoi, elle reste « à envoyer »
        const was = !!items[j].trash, same = was === !!n.deleted && (was || JSON.stringify(toItem(n)) === sent[j]);
        if(was && same){ delete S.notes[n.id]; await dbDel(n.id); continue; }
        if(was){ n.driveId = null; n.driveMod = null; } else { n.driveId = x.id; n.driveMod = x.modifiedTime; }
        if(same) n.dirty = false; else again = true;
        const c={...n}; delete c._new; await dbPut(c); }
    }
    if(Date.now() - (+localStorage.getItem("mn.archTry")||0) > 3600e3){ try{ localStorage.setItem("mn.archTry", String(Date.now())); await syncArchive(res.archive); localStorage.removeItem("mn.archTry"); }catch(e){ archErr = e.message; } }
    lastSync = Date.now(); syncErr = ""; syncErrMsg = ""; forceFull = false; try{ localStorage.setItem("mn.lastSync", String(lastSync)); }catch(_){}
    if(changed.length && S.main.kind==="welcome"){ newNote(); renderSide(); if(innerWidth<=520) setPane("list"); }
    else if(changed.length){ renderSide(); if(!(S.main.kind==="note"&&dirty)) { const cur=S.notes[S.main.id]; if(S.main.kind!=="note" || (cur && !cur._new && document.activeElement?.id!=="text")) renderMain(); } }
  }catch(e){ syncErr = e.message==="key" ? "key" : "net"; syncErrMsg = e.message; }
  syncing = false; setStatus();
  if(again) scheduleSync();
}
function scheduleSync(){ clearTimeout(syncT); syncT = setTimeout(sync, 3000); setStatus(); }
function syncSoon(ms){ clearTimeout(syncT); syncT = setTimeout(sync, ms); }
setInterval(() => sync(), 60000);
addEventListener("online", () => { setStatus(); syncSoon(500); });
addEventListener("offline", () => setStatus());

/* ===== Page État : ce qui se passe, et réparer ===== */
const APPV = "26";
function renderEtat(){
  const all = Object.values(S.notes), pend = all.filter(n => n.dirty && !n._new).length, ls = +localStorage.getItem("mn.lastSync") || lastSync;
  const row = (k,v) => `<div class="trow"><div class="tx"><div class="s">${k}</div><div class="t">${v}</div></div></div>`;
  $("#page").innerHTML = `<h2>État</h2>` +
    row("Version de l'app", APPV) +
    row("Relié au Drive", linked() ? "oui" : "non — touche « Relier au Drive » en bas") +
    row("Réseau", navigator.onLine ? "oui" : "non (tout marche quand même, ça partira plus tard)") +
    row("Notes sur cet appareil", plainNotes().length + (pend ? ` · ${pend} à envoyer` : " · rien en attente")) +
    row("Dernière synchro réussie", ls ? fmtLong(ls) : "jamais sur cet appareil") +
    row("Dernière erreur", esc(syncErrMsg || "aucune") + (archErr ? " · archive : " + esc(archErr) : "")) +
    `<div class="hint"><button class="pill primary" data-act="syncnow">Synchroniser maintenant</button> <button class="pill" data-act="repair">Réparer (tout reprendre du Drive)</button></div>
     <div class="hint">« Réparer » redemande toutes les notes au Drive. Ce que tu as écrit ici et qui n'est pas encore parti est gardé et envoyé.</div>`;
}
/* ===== Ligne d'état ===== */
function status(txt, cls){ $("#dot").className = "dot " + (cls||""); $("#status").textContent = txt; const w=$("#wStatus"); if(w) w.textContent = "État : " + txt + (syncErrMsg?" · "+syncErrMsg:""); }
function setStatus(){
  const pending = Object.values(S.notes).filter(n => n.dirty && !n._new).length, b = $("#syncBtn");
  b.hidden = true;
  if(!linked()){ status("Sur cet appareil", "local"); b.hidden=false; b.textContent="Relier au Drive"; b.onclick=()=>{
    const v = (prompt("Colle ici le lien ou la clé « Mes notes » envoyés par Claude") || "").trim(); const m = v.match(/cle=([\w-]+)/) || v.match(/^([\w-]{20,})$/);
    if(m){ try{ localStorage.setItem("mn.key", m[1]); }catch(_){} setStatus(); syncSoon(100); } else if(v) toast("Clé non reconnue"); }; return; }
  if(!navigator.onLine){ status("Hors ligne" + (pending?` · ${pending} à envoyer`:"") , "off"); return; }
  if(syncing){ status("Synchronisation…", "off"); return; }
  if(syncErr==="key"){ status("Clé du Drive refusée", "off"); return; }
  if(syncErr==="net"){ status("Drive injoignable" + (pending?` · ${pending} à envoyer`:""), "off"); b.hidden=false; b.textContent="Réessayer"; b.onclick=()=>sync(); return; }
  status(pending ? `${pending} à envoyer` : "À jour", pending ? "off" : "");
}

function toast(t, action, fn, ms){ const el=$("#toast"); el.textContent=t;
  if(action){ const b=document.createElement("button"); b.className="tbtn"; b.textContent=action; b.onclick=e=>{ e.stopPropagation(); el.classList.remove("show","act"); fn(); }; el.append(" ", b); el.classList.add("act"); } else el.classList.remove("act");
  el.classList.add("show"); clearTimeout(toast._t); toast._t=setTimeout(()=>el.classList.remove("show","act"), ms||2000); }

/* ===== Démarrage ===== */
(async () => {
  // 1. page blanche tout de suite, avant de lire quoi que ce soit : on peut écrire dès l'ouverture
  newNote(); setStatus();
  // 2. puis les notes de l'appareil (sans l'archive Evernote, lue seulement quand on l'ouvre)
  try{ (await dbAll()).forEach(n => { if(!S.notes[n.id]) S.notes[n.id] = n; }); }catch(e){ toast("Stockage indisponible sur cet appareil"); }
  S.archCount = (await kvGet("archCount").catch(()=>null)) || 0;
  renderSide(); setStatus();
  if(!S.archCount) setTimeout(() => kvGet("archive").then(a => { if(a && a.length){ S.archCount = a.length; kvSet("archCount", a.length).catch(()=>{}); renderSide(); } }).catch(()=>{}), 4000);
  const typed = (($("#text")||{}).value || "").trim();
  if(!typed && !plainNotes().length && !live().some(n=>n.kind!=="note")){
    S.main = {kind:"welcome"};
    $("#bar").innerHTML = `${backBtn}<span class="when"></span>`;
    $("#page").innerHTML = `<h2>Bienvenue</h2><div class="hint">Ton carnet est vide sur cet appareil.<br><br>
      ${linked() ? `Tes notes arrivent du Drive…<br><br>` : `Touche « Relier au Drive » en bas et colle la clé envoyée par Claude pour retrouver tes notes.<br><br>`}
      Ou <button class="pill" data-act="import">Importer le fichier de notes</button> préparé par Claude.<br><br>
      <button class="pill" id="wNew">Commencer une note</button><br><br><span id="wStatus"></span></div>`;
    $("#wNew").onclick=()=>newNote(); setStatus();
  }
  setTimeout(() => getTrash().then(t => { if(t.length) renderSide(); kvSet("trash", t).catch(()=>{}); }).catch(()=>{}), 800);
  try{ navigator.storage?.persist?.(); }catch(_){}            // demander au navigateur de ne jamais effacer les notes
  if(linked() && navigator.onLine) syncSoon(300);
  addEventListener("visibilitychange", () => { if(document.visibilityState==="visible") syncSoon(300); });
  if("serviceWorker" in navigator){
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if(had && !window._mnReloaded){ window._mnReloaded = true; commit(); setTimeout(() => location.reload(), 300); } });
    navigator.serviceWorker.register("sw.js").then(r => r.update && r.update()).catch(()=>{});
  }
})();
})();
