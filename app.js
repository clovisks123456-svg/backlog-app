// Backlog no iPhone (PWA). Sem bibliotecas de fora; só fala com api.github.com.
// O token (fine-grained, só do repo backlog-dados) fica criptografado no aparelho
// com AES-GCM, chave derivada do PIN (PBKDF2). Em memória só enquanto o app está aberto.
// Dados nunca entram no HTML como código: tudo por textContent.
"use strict";

const CONFIG = {
  owner: "clovisks123456-svg",
  repo: "backlog-dados",
  path: "backlog.json",
  branch: "main",
};
const SECOES = [
  ["entrada", "📥 Caixa de entrada"],  // despejos por voz; o Claude organiza no bom dia
  ["agora", "🔥 Agora"],
  ["so_voce", "👤 Só você pode fazer"],
  ["cadastro", "📦 Cadastro"],
  ["pos_black", "📅 Depois da Black"],
  ["futuro", "🗓️ Mais pra frente"],
];
const ITERACOES = 600000;       // PBKDF2
const MAX_TENTATIVAS = 5;       // PIN errado 5x = apaga a chave do aparelho
const TRANCA_MS = 5 * 60 * 1000; // em segundo plano > 5 min = pede PIN de novo
const K_COFRE = "bk_cofre", K_TENT = "bk_tentativas";

let token = null;      // só em memória
let dados = null;      // último backlog lido
let sha = null;        // versão do arquivo no GitHub
let escondidoEm = 0;
let editandoId = null;
const abertos = new Set();   // itens expandidos
const feitosAbertos = new Set();

const $ = (id) => document.getElementById(id);

// ---------- util ----------
function hojeISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function agoraISO() {  // hora local, igual ao backlog.py
  const d = new Date(), p = (n) => String(n).padStart(2, "0");
  return `${hojeISO()}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function novoId() {
  const b = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
function mesSeguinte(prazo) {
  let [a, m, d] = prazo.split("-").map(Number);
  if (m === 12) { a += 1; m = 1; } else { m += 1; }
  const ultimo = new Date(a, m, 0).getDate();
  d = Math.min(d, ultimo);
  return `${a}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function deB64(str) {
  return Uint8Array.from(atob(str.replace(/\s/g, "")), (c) => c.charCodeAt(0));
}
function status(msg, erro = false) {
  const el = $("status");
  el.textContent = msg || "";
  el.className = "status" + (erro ? " erro" : "");
}
function mostrar(tela) {
  for (const t of ["tela-config", "tela-pin", "tela-lista"]) $(t).hidden = t !== tela;
  const logado = tela === "tela-lista";
  $("btn-atualizar").hidden = !logado;
  $("btn-trancar").hidden = !logado;
}

// ---------- cofre (token criptografado com o PIN) ----------
async function derivarChave(pin, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: ITERACOES, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function guardarToken(tok, pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const chave = await derivarChave(pin, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, chave, new TextEncoder().encode(tok)));
  localStorage.setItem(K_COFRE, JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
  localStorage.setItem(K_TENT, "0");
}
async function abrirToken(pin) {
  const c = JSON.parse(localStorage.getItem(K_COFRE));
  const chave = await derivarChave(pin, deB64(c.salt));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: deB64(c.iv) }, chave, deB64(c.ct));
  return new TextDecoder().decode(pt);
}
function apagarCofre() {
  localStorage.removeItem(K_COFRE);
  localStorage.removeItem(K_TENT);
  token = null; dados = null; sha = null;
}

// ---------- GitHub ----------
const URL_ARQ = () => `https://api.github.com/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${CONFIG.path}`;
function cabecalhos() {
  return {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}
async function lerGitHub() {
  const r = await fetch(`${URL_ARQ()}?ref=${CONFIG.branch}&t=${Date.now()}`, { headers: cabecalhos(), cache: "no-store" });
  if (r.status === 401) throw new Error("Chave recusada (vencida ou apagada). Toque em 🔒 e depois em 'Apagar a chave' pra colar uma nova.");
  if (r.status === 404) throw new Error("Não achei o backlog no GitHub (a chave tem acesso ao repo backlog-dados?).");
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}.`);
  const j = await r.json();
  const texto = new TextDecoder().decode(deB64(j.content));
  const d = JSON.parse(texto);
  d.itens = d.itens || [];
  return { d, sha: j.sha };
}
async function gravarGitHub(d, shaAtual, mensagem) {
  const corpo = {
    message: `backlog (iPhone): ${mensagem}`.slice(0, 120),
    content: b64(new TextEncoder().encode(JSON.stringify(d, null, 2))),
    sha: shaAtual,
    branch: CONFIG.branch,
  };
  const r = await fetch(URL_ARQ(), { method: "PUT", headers: { ...cabecalhos(), "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
  if (r.status === 409 || r.status === 422) return null; // alguém (o PC) gravou antes: tenta de novo
  if (r.status === 401) throw new Error("Chave recusada (vencida ou apagada).");
  if (r.status === 403) throw new Error("A chave não tem permissão de gravar (Contents: Read and write).");
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status} ao gravar.`);
  return (await r.json()).content.sha;
}
// Aplica uma mudança sempre em cima da versão mais nova do GitHub (nunca sobrescreve o PC).
async function mudar(fn, mensagem) {
  status("Salvando…");
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    const atual = await lerGitHub();
    fn(atual.d);
    atual.d.atualizado_em = agoraISO();
    const novoSha = await gravarGitHub(atual.d, atual.sha, mensagem);
    if (novoSha) {
      dados = atual.d; sha = novoSha;
      render();
      status("Salvo ✓");
      setTimeout(() => status(""), 1500);
      return;
    }
  }
  throw new Error("Não consegui salvar (conflito). Toque em ⟳ e tente de novo.");
}

// ---------- operações (mesma lógica do backlog.py) ----------
function achar(d, id) { return d.itens.find((i) => i.id === id); }

function opAdicionar(secao, texto, detalhe, prazo, extra = {}) {
  const item = {
    id: novoId(), secao, texto: texto.trim(), detalhe: (detalhe || "").trim(),
    prazo: prazo || null, feito: false, criado_em: hojeISO(), feito_em: null, ...extra,
  };
  return mudar((d) => { d.itens.push(item); }, `+ ${item.texto.slice(0, 50)}`);
}
function opDespejar(texto) {
  const hora = agoraISO().slice(11, 16);
  return opAdicionar("entrada", texto, "", null, { despejo: true, criado_as: hora })
    .then(() => status("Despejado ✓ No bom dia o Claude organiza."));
}
function opMarcar(id, feito) {
  const proxId = novoId();
  const visto = dados && achar(dados, id);
  const nome = visto ? visto.texto : id;
  return mudar((d) => {
    const item = achar(d, id);
    if (!item) return;
    item.feito = feito;
    item.feito_em = feito ? hojeISO() : null;
    if (item.repete === "mensal" && item.prazo) {
      const prox = mesSeguinte(item.prazo);
      if (feito) {
        if (!d.itens.some((i) => i.texto === item.texto && i.prazo === prox)) {
          d.itens.push({ id: proxId, secao: item.secao, texto: item.texto, detalhe: item.detalhe, prazo: prox,
            feito: false, criado_em: hojeISO(), feito_em: null, repete: "mensal" });
        }
      } else {
        d.itens = d.itens.filter((i) => !(i !== item && i.texto === item.texto && i.prazo === prox && !i.feito));
      }
    }
  }, `${feito ? "feito" : "reaberto"} - ${nome.slice(0, 50)}`);
}
function opEditar(id, texto, detalhe, prazo, secao) {
  return mudar((d) => {
    const item = achar(d, id);
    if (!item) return;
    if (texto.trim()) item.texto = texto.trim();
    item.detalhe = detalhe.trim();
    item.prazo = prazo || null;
    if (SECOES.some(([k]) => k === secao)) item.secao = secao;
  }, `edita - ${texto.slice(0, 50)}`);
}
function opExcluir(id) {
  return mudar((d) => { d.itens = d.itens.filter((i) => i.id !== id); }, "exclui item");
}

// ---------- tela ----------
function el(tag, cls, texto) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (texto !== undefined) e.textContent = texto;
  return e;
}
function fmtData(iso) {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a.slice(2)}`;
}
function cardItem(item) {
  const card = el("div", "item" + (item.feito ? " feito" : ""));
  const linha = el("div", "linha");
  const chk = el("button", "check", item.feito ? "✓" : "");
  chk.setAttribute("aria-label", item.feito ? "Reabrir" : "Marcar como feito");
  chk.addEventListener("click", (ev) => { ev.stopPropagation(); executar(() => opMarcar(item.id, !item.feito)); });
  const txt = el("div", "txt");
  txt.appendChild(el("div", "", item.texto));
  if (item.prazo && !item.feito) {
    const h = hojeISO();
    const cls = item.prazo < h ? "prazo vencido" : item.prazo === h ? "prazo hoje" : "prazo";
    txt.appendChild(el("div", cls, (item.prazo < h ? "venceu " : item.prazo === h ? "hoje " : "") + fmtData(item.prazo) + (item.repete ? " · mensal" : "")));
  } else if (item.despejo && !item.feito) {
    txt.appendChild(el("div", "prazo", `despejo ${fmtData(item.criado_em)} ${item.criado_as || ""} · aguardando o Claude`));
  } else if (item.feito && item.feito_em) {
    txt.appendChild(el("div", "prazo", "feito " + fmtData(item.feito_em)));
  }
  linha.append(chk, txt);
  card.appendChild(linha);
  if (abertos.has(item.id)) {
    if (item.detalhe) card.appendChild(el("div", "detalhe", item.detalhe));
    const acoes = el("div", "acoes");
    const bEd = el("button", "", "Editar");
    bEd.addEventListener("click", (ev) => { ev.stopPropagation(); abrirDialogo(item); });
    const bEx = el("button", "perigo", "Excluir");
    bEx.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (confirm(`Excluir "${item.texto}"?`)) executar(() => opExcluir(item.id));
    });
    acoes.append(bEd, bEx);
    card.appendChild(acoes);
  }
  card.addEventListener("click", () => {
    abertos.has(item.id) ? abertos.delete(item.id) : abertos.add(item.id);
    render();
  });
  return card;
}
function render() {
  const lista = $("lista");
  lista.replaceChildren();
  if (!dados) return;
  const rotulos = Object.fromEntries(SECOES);
  const ordem = SECOES.map(([k]) => k);
  for (const i of dados.itens) if (!ordem.includes(i.secao)) ordem.push(i.secao);
  for (const chave of ordem) {
    const itens = dados.itens.filter((i) => i.secao === chave);
    const pend = itens.filter((i) => !i.feito).sort((a, b) =>
      (a.prazo ? 0 : 1) - (b.prazo ? 0 : 1) || (a.prazo || "").localeCompare(b.prazo || ""));
    const feitos = itens.filter((i) => i.feito).sort((a, b) => (b.feito_em || "").localeCompare(a.feito_em || ""));
    if (!pend.length && !feitos.length) continue;
    lista.appendChild(el("div", "secao", `${rotulos[chave] || chave} (${pend.length})`));
    for (const i of pend) lista.appendChild(cardItem(i));
    if (feitos.length) {
      const aberto = feitosAbertos.has(chave);
      const t = el("button", "feitos-toggle", `${aberto ? "▾" : "▸"} ${feitos.length} feito(s)`);
      t.addEventListener("click", () => { aberto ? feitosAbertos.delete(chave) : feitosAbertos.add(chave); render(); });
      lista.appendChild(t);
      if (aberto) for (const i of feitos.slice(0, 15)) lista.appendChild(cardItem(i));
    }
  }
}
function abrirDialogo(item) {
  editandoId = item ? item.id : null;
  $("dlg-titulo").textContent = item ? "Editar tarefa" : "Nova tarefa";
  $("f-texto").value = item ? item.texto : "";
  $("f-detalhe").value = item ? item.detalhe || "" : "";
  $("f-secao").value = item ? item.secao : "agora";
  $("f-prazo").value = item && item.prazo ? item.prazo : "";
  $("dlg-item").showModal();
}
async function executar(acao) {
  try { await acao(); }
  catch (e) { status(e.message, true); }
}
async function carregar() {
  status("Carregando…");
  const r = await lerGitHub();
  dados = r.d; sha = r.sha;
  render();
  status("");
}

// ---------- fluxo ----------
async function entrarComPin() {
  const pin = $("pin").value;
  $("pin").value = "";
  status("Abrindo…");
  try {
    token = await abrirToken(pin);
  } catch {
    const n = Number(localStorage.getItem(K_TENT) || 0) + 1;
    if (n >= MAX_TENTATIVAS) {
      apagarCofre();
      status("PIN errado 5 vezes: apaguei a chave deste aparelho. Cole uma nova.", true);
      mostrar("tela-config");
      return;
    }
    localStorage.setItem(K_TENT, String(n));
    $("pin-tentativas").textContent = `PIN errado (${n}/${MAX_TENTATIVAS}). Na ${MAX_TENTATIVAS}ª a chave é apagada.`;
    status("");
    return;
  }
  localStorage.setItem(K_TENT, "0");
  $("pin-tentativas").textContent = "";
  mostrar("tela-lista");
  executar(carregar);
}
async function salvarConfig() {
  const tok = $("cfg-token").value.trim();
  const p1 = $("cfg-pin").value, p2 = $("cfg-pin2").value;
  if (!/^github_pat_/.test(tok)) { status("Use uma chave fine-grained (começa com github_pat_).", true); return; }
  if (p1.length < 6) { status("PIN com pelo menos 6 dígitos.", true); return; }
  if (p1 !== p2) { status("Os PINs não batem.", true); return; }
  token = tok;
  try {
    await carregar(); // testa a chave antes de guardar
  } catch (e) { token = null; status(e.message, true); return; }
  status("Guardando a chave…");
  await guardarToken(tok, p1);
  $("cfg-token").value = $("cfg-pin").value = $("cfg-pin2").value = "";
  mostrar("tela-lista");
  status("");
}
function trancar() {
  token = null; dados = null; sha = null;
  $("lista").replaceChildren();
  mostrar("tela-pin");
}

function iniciar() {
  const sel = $("f-secao");
  for (const [k, r] of SECOES) { const o = el("option", "", r); o.value = k; sel.appendChild(o); }

  $("btn-salvar-config").addEventListener("click", () => executar(salvarConfig));
  $("btn-entrar").addEventListener("click", () => executar(entrarComPin));
  $("pin").addEventListener("keydown", (e) => { if (e.key === "Enter") executar(entrarComPin); });
  $("btn-esquecer").addEventListener("click", () => {
    if (confirm("Apagar a chave deste aparelho? Vai precisar colar de novo.")) { apagarCofre(); mostrar("tela-config"); }
  });
  $("btn-atualizar").addEventListener("click", () => executar(carregar));
  $("btn-trancar").addEventListener("click", trancar);
  $("btn-novo").addEventListener("click", () => abrirDialogo(null));
  $("btn-despejar").addEventListener("click", () => {
    $("d-texto").value = "";
    $("dlg-despejo").showModal();
    $("d-texto").focus();
  });
  $("d-cancelar").addEventListener("click", () => $("dlg-despejo").close());
  $("d-salvar").addEventListener("click", () => {
    const t = $("d-texto").value.trim();
    if (!t) { $("d-texto").focus(); return; }
    $("dlg-despejo").close();
    executar(() => opDespejar(t));
  });
  $("f-cancelar").addEventListener("click", () => $("dlg-item").close());
  $("f-salvar").addEventListener("click", () => {
    const texto = $("f-texto").value, detalhe = $("f-detalhe").value, secao = $("f-secao").value, prazo = $("f-prazo").value;
    if (!texto.trim()) { $("f-texto").focus(); return; }
    $("dlg-item").close();
    executar(() => editandoId ? opEditar(editandoId, texto, detalhe, prazo, secao) : opAdicionar(secao, texto, detalhe, prazo));
  });

  // segurança: em segundo plano por muito tempo, tira a chave da memória
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { escondidoEm = Date.now(); return; }
    if (token && escondidoEm && Date.now() - escondidoEm > TRANCA_MS) trancar();
    else if (token) executar(carregar);
  });

  mostrar(localStorage.getItem(K_COFRE) ? "tela-pin" : "tela-config");
}
iniciar();
