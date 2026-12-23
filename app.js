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
  ["futuro", "🗓️ Mais pra frente"],
];
// Diário (alimentação + treino + prints do Fitness): arquivo separado no mesmo repo privado.
const ARQ_DIARIO = "diario.json";
const ARQ_LEITURAS = "leituras.json"; // escrito SÓ pelo PC (Claude): análise de cada foto/print
const ARQ_BOMDIA = "bomdia.json";     // escrito SÓ pelo agente das 5h no PC
const PASTA_PRINTS = "prints";
// Aviso das 5h (Web Push): o app grava a inscrição em push.json, o PC (agente/publicar.py) manda o aviso.
// Chave PÚBLICA do VAPID; a privada fica só no PC (~/.config/kawacki_agente, fora do git).
const ARQ_PUSH = "push.json";
const VAPID_PUB = "BF6wTTRgc0XALZ-xo1KC_OsTh5_SgZCTqi_3QnkC-nL701qipc7fKh0hRQda1XcgiN9Fo5klNYFNzvc0WFF6pLA";
const K_PUSH = "bk_push_ok";
const REFEICOES = [
  ["cafe", "☕ Café da manhã"], ["almoco", "🍽️ Almoço"], ["lanche", "🥪 Lanche"],
  ["jantar", "🌙 Jantar"], ["beliscada", "🍫 Beliscada"], ["bebida", "🍺 Bebida"],
];
const ATIVIDADES = [
  ["academia", "🏋️ Academia"], ["tenis", "🎾 Tênis"], ["caminhada", "🚶 Caminhada"],
  ["corrida", "🏃 Corrida"], ["outro", "💪 Outro"],
];
const ITERACOES = 600000;       // PBKDF2
const MAX_TENTATIVAS = 5;       // PIN errado 5x = apaga a chave do aparelho
const TRANCA_MS = 5 * 60 * 1000; // em segundo plano > 5 min = pede PIN de novo
const K_COFRE = "bk_cofre", K_TENT = "bk_tentativas", K_ABA = "bk_aba";

let token = null;      // só em memória
let dados = null;      // último backlog lido
let sha = null;        // versão do arquivo no GitHub
let diario = null;     // último diário lido
let shaDiario = null;
let leituras = {};     // id do registro -> análise do Claude (só leitura aqui)
let bomdia = null;     // bomdia.json do agente das 5h (só leitura aqui)
let bomdiaBruto = false;
let aba = location.hash === "#bomdia" ? "bomdia"   // veio do toque na notificação
  : ["diario", "bomdia"].includes(localStorage.getItem(K_ABA)) ? localStorage.getItem(K_ABA) : "backlog";
const regAbertos = new Set();
let escondidoEm = 0;
let editandoId = null;
let editandoReg = null; // registro do diário sendo editado (null = novo)
const abertos = new Set();   // itens expandidos
const feitosAbertos = new Set();
const futurosAbertos = new Set();
const K_FECHADAS = "bk_secoes_fechadas"; // seções recolhidas (toque no título), lembra entre aberturas
const secoesFechadas = new Set((() => { try { return JSON.parse(localStorage.getItem(K_FECHADAS)) || []; } catch { return []; } })());
const DIAS_VISIVEIS = 7; // prazo mais longe que isso fica escondido em "mais pra frente"

const $ = (id) => document.getElementById(id);

// ---------- util ----------
function hojeISO(somarDias = 0) {
  const d = new Date();
  d.setDate(d.getDate() + somarDias);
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
  if (tela === "tela-pin") $("btn-face").hidden = !(faceSuportado() && localStorage.getItem(K_FACE));
  if (logado) trocarAba(aba);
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
// ---------- Face ID (chave de acesso / WebAuthn com PRF) ----------
// A chave de acesso (no chaveiro do iPhone, só abre com Face ID) devolve um segredo fixo (PRF) pra este app.
// Esse segredo vira a chave AES que tranca uma 2ª cópia do token. Nada vai pra servidor nenhum.
// O PIN continua valendo (cofre de sempre); apagar a chave do aparelho apaga os dois.
const K_FACE = "bk_cofre_face", K_FACE_NAO = "bk_face_nao";
function faceSuportado() { return !!(window.PublicKeyCredential && navigator.credentials && crypto.subtle); }
async function chaveDoPrf(prf) {
  return crypto.subtle.importKey("raw", new Uint8Array(prf), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function prfComFace(credId, salt) {
  const a = await navigator.credentials.get({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: location.hostname, timeout: 60000,
    allowCredentials: [{ type: "public-key", id: credId }], userVerification: "required",
    extensions: { prf: { eval: { first: salt } } } } });
  const r = a && a.getClientExtensionResults().prf;
  if (!r || !r.results || !r.results.first) throw new Error("sem PRF");
  return r.results.first;
}
async function ativarFace() {
  if (!token) return;
  const salt = crypto.getRandomValues(new Uint8Array(32));
  let cred;
  try {
    cred = await navigator.credentials.create({ publicKey: {
      rp: { name: "Backlog", id: location.hostname },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: "backlog", displayName: "Backlog" },
      challenge: crypto.getRandomValues(new Uint8Array(32)), timeout: 60000,
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
      extensions: { prf: { eval: { first: salt } } } } });
  } catch { status("Face ID cancelado: segue com o PIN.", true); return; }
  const ext = cred.getClientExtensionResults().prf || {};
  if (ext.enabled === false) {
    localStorage.setItem(K_FACE_NAO, "1"); $("oferta-face").hidden = true;
    status("Esse iPhone ainda não deixa (precisa do iOS 18). Segue com o PIN.", true); return;
  }
  const credId = new Uint8Array(cred.rawId);
  let prf = ext.results && ext.results.first;
  if (!prf) {
    status("Agora confirma o Face ID mais uma vez…");
    try { prf = await prfComFace(credId, salt); }
    catch { status("Não deu pra ligar o Face ID neste iPhone. Segue com o PIN.", true); return; }
  }
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await chaveDoPrf(prf), new TextEncoder().encode(token)));
  localStorage.setItem(K_FACE, JSON.stringify({ v: 1, cred: b64(credId), salt: b64(salt), iv: b64(iv), ct: b64(ct) }));
  $("oferta-face").hidden = true;
  status("🙂 Face ID ligado! Na próxima vez é só olhar pro celular.");
}
async function entrarComFace() {
  const c = JSON.parse(localStorage.getItem(K_FACE) || "null");
  if (!c) return;
  status("Abrindo…");
  try {
    const prf = await prfComFace(deB64(c.cred), deB64(c.salt));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: deB64(c.iv) }, await chaveDoPrf(prf), deB64(c.ct));
    token = new TextDecoder().decode(pt);
  } catch {
    status("Face ID não abriu. Entra com o PIN.", true);
    $("pin").focus();
    return;
  }
  mostrar("tela-lista");
  executar(carregar);
}
function ofertaFace() {  // depois de entrar com PIN: oferece ligar o Face ID (uma vez; "Agora não" esconde)
  $("oferta-face").hidden = !faceSuportado() || !!localStorage.getItem(K_FACE) || !!localStorage.getItem(K_FACE_NAO);
}

function apagarCofre() {
  localStorage.removeItem(K_COFRE);
  localStorage.removeItem(K_TENT);
  localStorage.removeItem(K_FACE);
  localStorage.removeItem(K_FACE_NAO);
  token = null; dados = null; sha = null; diario = null; shaDiario = null; leituras = {}; bomdia = null;
}

// ---------- GitHub ----------
const URL_ARQ = (caminho = CONFIG.path) =>
  `https://api.github.com/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${caminho}`;
function cabecalhos() {
  return {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}
// Lê um arquivo do repo. Devolve null se não existe (404).
async function lerArquivo(caminho) {
  const r = await fetch(`${URL_ARQ(caminho)}?ref=${CONFIG.branch}&t=${Date.now()}`, { headers: cabecalhos(), cache: "no-store" });
  if (r.status === 401) throw new Error("Chave recusada (vencida ou apagada). Toque em 🔒 e depois em 'Apagar a chave' pra colar uma nova.");
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}.`);
  const j = await r.json();
  return { texto: new TextDecoder().decode(deB64(j.content || "")), sha: j.sha };
}
// Grava bytes num arquivo. shaAtual null = arquivo novo. Devolve o sha novo, ou null em conflito.
async function gravarArquivo(caminho, bytes, shaAtual, mensagem) {
  const corpo = { message: mensagem.slice(0, 120), content: b64(bytes), branch: CONFIG.branch };
  if (shaAtual) corpo.sha = shaAtual;
  const r = await fetch(URL_ARQ(caminho), { method: "PUT", headers: { ...cabecalhos(), "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
  if (r.status === 409 || r.status === 422) return null; // alguém (o PC) gravou antes: tenta de novo
  if (r.status === 401) throw new Error("Chave recusada (vencida ou apagada).");
  if (r.status === 403) throw new Error("A chave não tem permissão de gravar (Contents: Read and write).");
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status} ao gravar.`);
  return (await r.json()).content.sha;
}
async function apagarArquivo(caminho, mensagem) {
  const atual = await lerArquivo(caminho);
  if (!atual) return;
  const r = await fetch(URL_ARQ(caminho), { method: "DELETE", headers: { ...cabecalhos(), "Content-Type": "application/json" },
    body: JSON.stringify({ message: mensagem.slice(0, 120), sha: atual.sha, branch: CONFIG.branch }) });
  if (!r.ok && r.status !== 404) throw new Error(`GitHub respondeu ${r.status} ao apagar o print.`);
}
async function lerGitHub() {
  const a = await lerArquivo(CONFIG.path);
  if (!a) throw new Error("Não achei o backlog no GitHub (a chave tem acesso ao repo backlog-dados?).");
  const d = JSON.parse(a.texto);
  d.itens = d.itens || [];
  return { d, sha: a.sha };
}
function gravarGitHub(d, shaAtual, mensagem) {
  return gravarArquivo(CONFIG.path, new TextEncoder().encode(JSON.stringify(d, null, 2)), shaAtual, `backlog (iPhone): ${mensagem}`);
}
async function lerDiario() {
  const a = await lerArquivo(ARQ_DIARIO);
  if (!a) return { d: { versao: 1, registros: [] }, sha: null }; // primeira vez: cria no 1º registro
  const d = JSON.parse(a.texto);
  d.registros = d.registros || [];
  return { d, sha: a.sha };
}
// Bom dia do agente das 5h (escrito SÓ pelo PC): resumo + bom dia bruto.
async function lerBomdia() {
  const a = await lerArquivo(ARQ_BOMDIA);
  return a ? JSON.parse(a.texto) : null;
}
async function lerLeituras() {
  const a = await lerArquivo(ARQ_LEITURAS);
  if (!a) return {};
  const j = JSON.parse(a.texto);
  return (j && typeof j.leituras === "object" && j.leituras) || {};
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

// ---------- diário ----------
async function mudarDiario(fn, mensagem) {
  status("Salvando…");
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    const atual = await lerDiario();
    fn(atual.d);
    atual.d.atualizado_em = agoraISO();
    const bytes = new TextEncoder().encode(JSON.stringify(atual.d, null, 2));
    const novoSha = await gravarArquivo(ARQ_DIARIO, bytes, atual.sha, `diário (iPhone): ${mensagem}`);
    if (novoSha) {
      diario = atual.d; shaDiario = novoSha;
      renderDiario();
      status("Salvo ✓");
      setTimeout(() => status(""), 1500);
      return;
    }
  }
  throw new Error("Não consegui salvar (conflito). Toque em ⟳ e tente de novo.");
}
function opRegistrar(campos, mensagem) {
  const reg = { id: novoId(), data: hojeISO(), hora: agoraISO().slice(11, 16), ...campos };
  if (reg.texto !== undefined) reg.texto = String(reg.texto).trim();
  return mudarDiario((d) => { d.registros.push(reg); }, mensagem);
}
function opExcluirRegistro(id) {
  const reg = diario && diario.registros.find((r) => r.id === id);
  return mudarDiario((d) => { d.registros = d.registros.filter((r) => r.id !== id); }, "exclui registro")
    .then(() => (reg && reg.arquivo ? apagarArquivo(reg.arquivo, "diário (iPhone): apaga print") : null));
}
// Print do Fitness: reduz pra JPEG ~1080px de largura (lê bem e fica leve) e sobe pra prints/.
async function comprimirImagem(arquivo) {
  const bmp = await createImageBitmap(arquivo);
  const esc = Math.min(1, 1080 / bmp.width);
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * esc); c.height = Math.round(bmp.height * esc);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.82));
  if (!blob) throw new Error("Não consegui ler a imagem.");
  return new Uint8Array(await blob.arrayBuffer());
}
// Sobe a foto (print do Fitness ou foto do prato) e devolve o caminho no repo.
async function enviarFoto(arquivo, data) {
  status("Enviando a foto…");
  const bytes = await comprimirImagem(arquivo);
  const nome = `${PASTA_PRINTS}/${data}_${agoraISO().slice(11).replace(/:/g, "")}_${novoId()}.jpg`;
  const ok = await gravarArquivo(nome, bytes, null, `diário (iPhone): foto ${data}`);
  if (!ok) throw new Error("Não consegui enviar a foto. Tente de novo.");
  return nome;
}
// Editar: troca os campos; foto nova substitui a antiga (a antiga é apagada depois de salvar).
async function opEditarRegistro(id, campos, foto) {
  const antigo = diario && diario.registros.find((r) => r.id === id);
  if (foto) campos.arquivo = await enviarFoto(foto, campos.data);
  if (campos.texto !== undefined) campos.texto = String(campos.texto).trim();
  await mudarDiario((d) => {
    const r = d.registros.find((x) => x.id === id);
    if (!r) throw new Error("Esse registro não existe mais. Toque em ⟳.");
    Object.assign(r, campos);
  }, "edita registro");
  if (foto && antigo && antigo.arquivo && antigo.arquivo !== campos.arquivo) {
    await apagarArquivo(antigo.arquivo, "diário (iPhone): troca foto");
  }
}
async function opRegistrarComFoto(campos, foto, mensagem) {
  if (foto) campos.arquivo = await enviarFoto(foto, campos.data);
  return opRegistrar(campos, mensagem);
}
function refeicaoPadrao() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  return h < 10.5 ? "cafe" : h < 15 ? "almoco" : h < 18.5 ? "lanche" : "jantar";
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
  chk.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const marcando = !item.feito;
    executar(() => opMarcar(item.id, marcando).then(() => { if (marcando) mostrarDesfazer(item); }));
  });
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
    const limite = hojeISO(DIAS_VISIVEIS);
    const todosPend = itens.filter((i) => !i.feito).sort((a, b) =>
      (a.prazo ? 0 : 1) - (b.prazo ? 0 : 1) || (a.prazo || "").localeCompare(b.prazo || ""));
    const pend = todosPend.filter((i) => !i.prazo || i.prazo <= limite);
    const futuros = todosPend.filter((i) => i.prazo && i.prazo > limite);
    // feitos não aparecem mais (pedido 23/12); desfazer fica na barra logo depois de marcar
    if (!todosPend.length) continue;
    const fechada = secoesFechadas.has(chave);
    const cab = el("button", "secao secao-btn", `${fechada ? "▸" : "▾"} ${rotulos[chave] || chave} (${pend.length})`);
    cab.addEventListener("click", () => {
      fechada ? secoesFechadas.delete(chave) : secoesFechadas.add(chave);
      localStorage.setItem(K_FECHADAS, JSON.stringify([...secoesFechadas]));
      render();
    });
    lista.appendChild(cab);
    if (fechada) continue;
    for (const i of pend) lista.appendChild(cardItem(i));
    if (futuros.length) {
      const aberto = futurosAbertos.has(chave);
      const t = el("button", "feitos-toggle",
        `${aberto ? "▾" : "▸"} ${futuros.length} mais pra frente (próximo ${fmtData(futuros[0].prazo)})`);
      t.addEventListener("click", () => { aberto ? futurosAbertos.delete(chave) : futurosAbertos.add(chave); render(); });
      lista.appendChild(t);
      if (aberto) for (const i of futuros) lista.appendChild(cardItem(i));
    }
  }
}
// barra "✓ Feito · Desfazer" por alguns segundos depois de marcar (os feitos não aparecem na lista)
let timerDesfazer = null;
function mostrarDesfazer(item) {
  const bar = $("desfazer");
  bar.replaceChildren();
  bar.appendChild(el("span", "", "✓ Feito: " + item.texto.slice(0, 40)));
  const b = el("button", "", "Desfazer");
  b.addEventListener("click", () => { bar.hidden = true; executar(() => opMarcar(item.id, false)); });
  bar.appendChild(b);
  bar.hidden = false;
  clearTimeout(timerDesfazer);
  timerDesfazer = setTimeout(() => { bar.hidden = true; }, 8000);
}
function segundaDaSemana(iso) {
  const [a, m, d] = iso.split("-").map(Number);
  const dt = new Date(a, m - 1, d);
  dt.setDate(dt.getDate() - ((dt.getDay() + 6) % 7));
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}
function rotuloDia(iso) {
  const h = hojeISO();
  const ontem = new Date(); ontem.setDate(ontem.getDate() - 1);
  const o = `${ontem.getFullYear()}-${String(ontem.getMonth() + 1).padStart(2, "0")}-${String(ontem.getDate()).padStart(2, "0")}`;
  if (iso === h) return "Hoje";
  if (iso === o) return "Ontem";
  const [a, m, d] = iso.split("-").map(Number);
  const dia = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"][new Date(a, m - 1, d).getDay()];
  return `${dia} ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}`;
}
function cardRegistro(r) {
  const nomes = Object.fromEntries([...REFEICOES, ...ATIVIDADES]);
  const card = el("div", "item reg");
  let titulo;
  if (r.tipo === "refeicao") titulo = nomes[r.refeicao] || "🍽️ Refeição";
  else if (r.tipo === "treino") titulo = nomes[r.atividade] || "💪 Treino";
  else if (r.tipo === "peso") titulo = `⚖️ Peso: ${fmtKg(Number(r.kg))} kg`;
  else titulo = "📷 Print do Fitness";
  const topo = el("div", "reg-topo");
  topo.append(el("span", "reg-titulo", titulo), el("span", "prazo", r.hora || ""));
  card.appendChild(topo);
  if (r.texto) card.appendChild(el("div", "reg-texto", r.texto));
  const lt = leituras[r.id];
  if (lt && lt.resumo) {
    card.appendChild(el("div", "reg-claude", "🤖 " + lt.resumo));
    if (lt.comentario && regAbertos.has(r.id)) card.appendChild(el("div", "reg-texto", lt.comentario));
  } else if (r.arquivo) {
    card.appendChild(el("div", "prazo", "📷 foto enviada · o Claude lê no bom dia"));
  }
  if (regAbertos.has(r.id)) {
    const acoes = el("div", "acoes");
    const bEd = el("button", "", "Editar");
    bEd.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (r.tipo === "refeicao") abrirRefeicao(r);
      else if (r.tipo === "peso") abrirPeso(r);
      else abrirTreino(r.atividade, r);
    });
    const bEx = el("button", "perigo", "Excluir");
    bEx.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (confirm(`Excluir "${titulo}" de ${rotuloDia(r.data)}?`)) executar(() => opExcluirRegistro(r.id));
    });
    acoes.append(bEd, bEx);
    card.appendChild(acoes);
  }
  card.addEventListener("click", () => {
    regAbertos.has(r.id) ? regAbertos.delete(r.id) : regAbertos.add(r.id);
    renderDiario();
  });
  return card;
}
// ---------- sequência da academia ----------
// Folga de até 2 dias seguidos não quebra a sequência (fim de semana, descanso). 3 dias parado zera.
const FOLGA_MAX = 2;
function diasEntre(a, b) {
  const [y1, m1, d1] = a.split("-").map(Number), [y2, m2, d2] = b.split("-").map(Number);
  return Math.round((new Date(y2, m2 - 1, d2) - new Date(y1, m1 - 1, d1)) / 86400000);
}
function sequencias(regs) {
  const dias = [...new Set(regs.filter((r) => r.tipo === "treino" && r.atividade === "academia").map((r) => r.data))].sort();
  let atual = 0, recorde = 0, ant = null;
  for (const d of dias) {
    atual = ant && diasEntre(ant, d) <= FOLGA_MAX + 1 ? atual + 1 : 1;
    recorde = Math.max(recorde, atual);
    ant = d;
  }
  if (!ant || diasEntre(ant, hojeISO()) > FOLGA_MAX + 1) atual = 0; // parou há mais de 2 dias
  const mes = hojeISO().slice(0, 7);
  return { atual, recorde, noMes: dias.filter((d) => d.startsWith(mes)).length, ultimo: ant };
}
function blocoSequencia(box, regs) {
  const s = sequencias(regs);
  if (!s.recorde) return;
  const c = el("div", "seq-card");
  c.appendChild(el("div", "seq-n", s.atual ? `🔥 ${s.atual}` : "🔥 0"));
  const t = el("div", "seq-txt");
  t.appendChild(el("div", "", s.atual ? `treino${s.atual > 1 ? "s" : ""} de academia seguido${s.atual > 1 ? "s" : ""}` : "sequência zerada: bora voltar hoje?"));
  t.appendChild(el("div", "nota", `recorde ${s.recorde} · ${s.noMes} no mês · folga de até ${FOLGA_MAX} dias não quebra`));
  c.appendChild(t);
  box.appendChild(c);
}

// ---------- peso ----------
const PESO_INICIAL = 108, METAS_PESO = [100, 95];
function pesosPorDia(regs) {  // último peso de cada dia
  const m = new Map();
  for (const r of regs.filter((r) => r.tipo === "peso" && Number(r.kg) > 0)
    .sort((a, b) => (a.data + (a.hora || "")).localeCompare(b.data + (b.hora || "")))) m.set(r.data, Number(r.kg));
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}
const fmtKg = (n) => n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
function svg(tag, attrs, texto) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (texto !== undefined) e.textContent = texto;
  return e;
}
function blocoPeso(box, regs) {
  const pts = pesosPorDia(regs);
  box.appendChild(el("div", "secao", "⚖️ Peso (meta 1: 100 kg · meta 2: 95 kg)"));
  if (!pts.length) {
    box.appendChild(el("p", "nota", "Nenhum peso anotado ainda. Toque em ⚖️ Peso: em jejum, de manhã, sempre na mesma balança."));
    return;
  }
  const atual = pts[pts.length - 1][1];
  const semanaAtras = pts.filter(([d]) => diasEntre(d, hojeISO()) >= 7).pop();
  const proxMeta = METAS_PESO.find((m) => atual > m);
  const linhas = [`Agora: ${fmtKg(atual)} kg (${atual <= PESO_INICIAL ? "−" : "+"}${fmtKg(Math.abs(PESO_INICIAL - atual))} desde os ${PESO_INICIAL})`];
  if (semanaAtras) {
    const dif = atual - semanaAtras[1];
    linhas.push(`Na última semana: ${dif <= 0 ? "−" : "+"}${fmtKg(Math.abs(dif))} kg`);
  }
  linhas.push(proxMeta ? `Faltam ${fmtKg(atual - proxMeta)} kg pros ${proxMeta}` : "🏆 Meta 2 batida!");
  const c = el("div", "peso-card");
  c.appendChild(el("div", "peso-atual", linhas[0]));
  for (const l of linhas.slice(1)) c.appendChild(el("div", "nota", l));

  // gráfico de linha (SVG): eixo x = dias desde o 1º peso, eixo y entre 94 e o maior peso
  const W = 340, H = 160, P = { e: 30, d: 8, t: 10, b: 20 };
  const ini = pts[0][0], fim = hojeISO(), span = Math.max(7, diasEntre(ini, fim));
  const yMax = Math.ceil(Math.max(PESO_INICIAL, ...pts.map((p) => p[1])) + 1), yMin = Math.floor(Math.min(METAS_PESO[1], ...pts.map((p) => p[1])) - 1);
  const x = (d) => P.e + (diasEntre(ini, d) / span) * (W - P.e - P.d);
  const y = (kg) => P.t + ((yMax - kg) / (yMax - yMin)) * (H - P.t - P.b);
  const g = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "peso-graf", role: "img", "aria-label": "gráfico do peso" });
  for (const m of METAS_PESO) {
    g.appendChild(svg("line", { x1: P.e, x2: W - P.d, y1: y(m), y2: y(m), class: "peso-meta" }));
    g.appendChild(svg("text", { x: P.e - 4, y: y(m) + 4, "text-anchor": "end", class: "peso-eixo" }, String(m)));
  }
  g.appendChild(svg("text", { x: P.e - 4, y: y(yMax) + 8, "text-anchor": "end", class: "peso-eixo" }, String(yMax)));
  g.appendChild(svg("text", { x: P.e, y: H - 4, class: "peso-eixo" }, fmtData(ini).slice(0, 5)));
  g.appendChild(svg("text", { x: W - P.d, y: H - 4, "text-anchor": "end", class: "peso-eixo" }, "hoje"));
  if (pts.length > 1) g.appendChild(svg("polyline", { points: pts.map(([d, kg]) => `${x(d).toFixed(1)},${y(kg).toFixed(1)}`).join(" "), class: "peso-linha" }));
  for (const [d, kg] of pts) g.appendChild(svg("circle", { cx: x(d).toFixed(1), cy: y(kg).toFixed(1), r: 3, class: "peso-ponto" }));
  c.appendChild(g);
  box.appendChild(c);
}
function abrirPeso(reg) {
  editandoReg = reg && reg.id ? reg : null;
  $("p-data").value = editandoReg ? editandoReg.data : hojeISO();
  const ult = diario ? pesosPorDia(diario.registros).pop() : null;
  $("p-kg").value = editandoReg ? String(editandoReg.kg).replace(".", ",") : "";
  $("p-kg").placeholder = ult ? `último: ${fmtKg(ult[1])}` : "ex.: 107,4";
  $("dlg-peso").showModal();
}

function renderDiario() {
  const box = $("diario-lista"), resumo = $("diario-resumo");
  box.replaceChildren(); resumo.replaceChildren();
  if (!diario) return;
  const regs = diario.registros;
  const seg = segundaDaSemana(hojeISO());
  const semana = regs.filter((r) => r.data >= seg);
  const conta = (at) => semana.filter((r) => r.tipo === "treino" && r.atividade === at).length;
  const outros = semana.filter((r) => r.tipo === "treino" && !["academia", "tenis"].includes(r.atividade)).length;
  const diasComida = new Set(semana.filter((r) => r.tipo === "refeicao").map((r) => r.data)).size;
  let minutos = 0, calorias = 0;
  for (const r of semana) {
    const lt = leituras[r.id];
    if (r.tipo !== "treino" || !lt) continue;
    minutos += Number(lt.minutos) || 0;
    calorias += Number(lt.cal_ativas) || 0;
  }
  resumo.appendChild(el("div", "secao", `📊 Esta semana (desde ${fmtData(seg)})`));
  const grade = el("div", "placar");
  for (const [rot, n] of [["🏋️ Academia", conta("academia")], ["🎾 Tênis", conta("tenis")],
    ["💪 Outros", outros], ["⏱️ Minutos*", minutos], ["🔥 Cal ativas*", calorias],
    ["🍽️ Dias anotando", `${diasComida}/7`]]) {
    const c = el("div", "placar-item");
    c.append(el("div", "placar-n", String(n)), el("div", "placar-rot", rot));
    grade.appendChild(c);
  }
  resumo.appendChild(grade);
  resumo.appendChild(el("p", "nota", "* dos treinos que o Claude já leu (sem print: tempo anotado e calorias pela média)."));

  // gráfico: minutos de treino por dia da semana (seg..dom), barra proporcional
  const dias = [];
  const [sa, sm, sd] = seg.split("-").map(Number);
  for (let k = 0; k < 7; k++) {
    const dt = new Date(sa, sm - 1, sd + k);
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    let min = 0, cal = 0, n = 0;
    for (const r of semana) {
      if (r.tipo !== "treino" || r.data !== iso) continue;
      n++;
      const lt = leituras[r.id];
      if (lt) { min += Number(lt.minutos) || 0; cal += Number(lt.cal_ativas) || 0; }
    }
    dias.push({ iso, rot: ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"][k], min, cal, n });
  }
  const maxMin = Math.max(60, ...dias.map((x) => x.min));
  const graf = el("div", "grafico");
  for (const x of dias) {
    const col = el("div", "graf-col" + (x.iso === hojeISO() ? " hoje" : ""));
    col.appendChild(el("div", "graf-val", x.min ? `${x.min}′` : x.n ? "✓" : ""));
    const barra = el("div", "graf-barra");
    barra.style.height = `${Math.round((x.min / maxMin) * 100)}%`;
    const trilho = el("div", "graf-trilho");
    trilho.appendChild(barra);
    col.appendChild(trilho);
    col.appendChild(el("div", "graf-cal", x.cal ? `${x.cal}` : ""));
    col.appendChild(el("div", "graf-rot", x.rot));
    graf.appendChild(col);
  }
  resumo.appendChild(el("div", "secao", "📈 Minutos de treino por dia (embaixo: cal ativas)"));
  resumo.appendChild(graf);
  blocoSequencia(resumo, regs);
  blocoPeso(resumo, regs);

  const limite = new Date(); limite.setDate(limite.getDate() - 14);
  const lim = `${limite.getFullYear()}-${String(limite.getMonth() + 1).padStart(2, "0")}-${String(limite.getDate()).padStart(2, "0")}`;
  const recentes = regs.filter((r) => r.data >= lim)
    .sort((a, b) => b.data.localeCompare(a.data) || (b.hora || "").localeCompare(a.hora || ""));
  if (!recentes.length) {
    box.appendChild(el("p", "nota", "Nada anotado ainda. Use os botões acima: o que comeu, treino ou print do Fitness."));
    return;
  }
  let diaAtual = null;
  for (const r of recentes) {
    if (r.data !== diaAtual) { diaAtual = r.data; box.appendChild(el("div", "secao", rotuloDia(r.data))); }
    box.appendChild(cardRegistro(r));
  }
}
// Texto simples do agente: "## " = título, "- " = item, resto = parágrafo. Tudo via textContent.
// ---------- aviso das 5h (Web Push) ----------
function pushSuportado() { return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window; }
function chaveVapid(s) {
  const b = atob((s + "=".repeat((4 - s.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
function blocoAviso(box) {
  if (!pushSuportado()) {
    if (!navigator.standalone && /iPhone|iPad/.test(navigator.userAgent))
      box.appendChild(el("p", "nota", "🔔 Pra receber o aviso das 5h, abra o app pelo ícone da tela inicial."));
    return;
  }
  if (Notification.permission === "denied") {
    box.appendChild(el("p", "nota", "🔕 Notificação bloqueada. Pra ligar: Ajustes › Notificações › Backlog."));
    return;
  }
  if (Notification.permission === "granted" && localStorage.getItem(K_PUSH) === "1") return; // já ligado
  const b = el("button", "primario aviso-btn", "🔔 Receber aviso às 5h quando o bom dia ficar pronto");
  b.addEventListener("click", () => executar(ativarAviso));
  box.appendChild(b);
}
async function ativarAviso() {
  const perm = await Notification.requestPermission(); // tem que ser o 1º await (toque do usuário)
  if (perm !== "granted") { status("Sem permissão de notificação: nada ligado.", true); renderBomdia(); return; }
  status("Ligando o aviso…");
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription())
    || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chaveVapid(VAPID_PUB) });
  const nova = { ...sub.toJSON(), criado_em: agoraISO(), aparelho: /iPad/.test(navigator.userAgent) ? "iPad" : "iPhone" };
  for (let t = 0; t < 4; t++) {
    const atual = await lerArquivo(ARQ_PUSH);
    const d = atual ? JSON.parse(atual.texto) : { versao: 1, assinaturas: [] };
    d.assinaturas = (d.assinaturas || []).filter((a) => a.endpoint !== nova.endpoint);
    d.assinaturas.push(nova);
    const ok = await gravarArquivo(ARQ_PUSH, new TextEncoder().encode(JSON.stringify(d, null, 2)),
      atual ? atual.sha : null, "aviso das 5h ligado (iPhone)");
    if (ok) {
      localStorage.setItem(K_PUSH, "1");
      status("🔔 Pronto! Amanhã às 5h chega o aviso.");
      renderBomdia();
      return;
    }
  }
  throw new Error("Não consegui gravar o aviso no GitHub. Tenta de novo.");
}

function renderBomdia() {
  const box = $("bomdia-conteudo");
  box.replaceChildren();
  blocoAviso(box);
  if (!bomdia) {
    box.appendChild(el("p", "nota", "Ainda não tem bom dia do agente. Ele roda todo dia às 5h no PC."));
    return;
  }
  const g = bomdia.gerado_em || "";
  const quando = g.slice(0, 10) === hojeISO() ? `hoje às ${g.slice(11, 16)}` : `${fmtData(g.slice(0, 10))} às ${g.slice(11, 16)}`;
  box.appendChild(el("p", "nota", `🤖 Gerado ${quando}` + (bomdia.fotos_lidas ? ` · leu ${bomdia.fotos_lidas} foto(s)` : "")));
  if (g.slice(0, 10) !== hojeISO()) box.appendChild(el("p", "bd-aviso", "⚠️ Esse bom dia não é de hoje: o agente não rodou (PC desligado?)."));
  if (bomdia.erro) box.appendChild(el("p", "bd-aviso", "⚠️ O agente teve problema: " + bomdia.erro));
  const card = el("div", "bd-card");
  for (const linha of String(bomdia.resumo || "").split("\n")) {
    const t = linha.trim();
    if (!t) continue;
    if (t.startsWith("## ")) card.appendChild(el("div", "bd-titulo", t.slice(3)));
    else if (t.startsWith("- ")) card.appendChild(el("div", "bd-item", "• " + t.slice(2)));
    else card.appendChild(el("p", "bd-p", t));
  }
  if (card.childNodes.length) box.appendChild(card);
  if (bomdia.bruto) {
    const b = el("button", "feitos-toggle", `${bomdiaBruto ? "▾" : "▸"} dados completos do bom dia`);
    b.addEventListener("click", () => { bomdiaBruto = !bomdiaBruto; renderBomdia(); });
    box.appendChild(b);
    if (bomdiaBruto) box.appendChild(el("pre", "bd-bruto", bomdia.bruto));
  }
}
function trocarAba(nova) {
  aba = nova;
  localStorage.setItem(K_ABA, nova);
  $("view-backlog").hidden = nova !== "backlog";
  $("view-diario").hidden = nova !== "diario";
  $("view-bomdia").hidden = nova !== "bomdia";
  $("aba-backlog").classList.toggle("ativa", nova === "backlog");
  $("aba-diario").classList.toggle("ativa", nova === "diario");
  $("aba-bomdia").classList.toggle("ativa", nova === "bomdia");
  $("btn-despejar").hidden = $("btn-novo").hidden = nova !== "backlog";
}
function abrirRefeicao(reg) {
  editandoReg = reg && reg.id ? reg : null;
  $("r-tipo").value = editandoReg ? editandoReg.refeicao : refeicaoPadrao();
  $("r-data").value = editandoReg ? editandoReg.data : hojeISO();
  $("r-texto").value = editandoReg ? editandoReg.texto || "" : "";
  $("r-foto").value = "";
  $("r-foto-rot").textContent = editandoReg && editandoReg.arquivo
    ? "📷 Trocar a foto (já tem uma; deixe vazio pra manter)" : "📷 Foto do prato (opcional)";
  $("dlg-refeicao").showModal();
}
function abrirTreino(atividade, reg) {
  editandoReg = reg && reg.id ? reg : null;
  $("t-atividade").value = atividade || "outro";
  $("t-data").value = editandoReg ? editandoReg.data : hojeISO();
  $("t-texto").value = editandoReg ? editandoReg.texto || "" : "";
  $("t-foto").value = "";
  $("t-foto-rot").textContent = editandoReg && editandoReg.arquivo
    ? "📷 Trocar o print (já tem um; deixe vazio pra manter)" : "📷 Print do Fitness (opcional)";
  $("dlg-treino").showModal();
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
  const [r, rd, lt, bd] = await Promise.all([lerGitHub(), lerDiario().catch(() => null),
    lerLeituras().catch(() => null), lerBomdia().catch(() => null)]);
  dados = r.d; sha = r.sha;
  if (rd) { diario = rd.d; shaDiario = rd.sha; }
  if (lt) leituras = lt;
  bomdia = bd;
  render();
  renderDiario();
  renderBomdia();
  status(rd ? "" : "Backlog ok, mas não consegui ler o diário. Toque em ⟳.");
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
  ofertaFace();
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
  localStorage.removeItem(K_FACE); // chave nova: o Face ID antigo trancava a chave velha
  $("cfg-token").value = $("cfg-pin").value = $("cfg-pin2").value = "";
  mostrar("tela-lista");
  ofertaFace();
  status("");
}
function trancar() {
  token = null; dados = null; sha = null; diario = null; shaDiario = null; leituras = {}; bomdia = null;
  $("lista").replaceChildren();
  $("bomdia-conteudo").replaceChildren();
  $("diario-lista").replaceChildren();
  $("diario-resumo").replaceChildren();
  mostrar("tela-pin");
}

function iniciar() {
  const sel = $("f-secao");
  for (const [k, r] of SECOES) { const o = el("option", "", r); o.value = k; sel.appendChild(o); }
  for (const [k, r] of REFEICOES) { const o = el("option", "", r); o.value = k; $("r-tipo").appendChild(o); }
  for (const [k, r] of ATIVIDADES) { const o = el("option", "", r); o.value = k; $("t-atividade").appendChild(o); }

  // aviso das 5h: service worker só pra notificação; toque no aviso com o app aberto -> aba Bom dia
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("message", (e) => {
      if (e.data && e.data.abrir === "bomdia") { trocarAba("bomdia"); if (token) executar(carregar); }
    });
  }
  if (location.hash === "#bomdia") history.replaceState(null, "", location.pathname + location.search);

  // abas
  $("aba-backlog").addEventListener("click", () => trocarAba("backlog"));
  $("aba-diario").addEventListener("click", () => trocarAba("diario"));
  $("aba-bomdia").addEventListener("click", () => trocarAba("bomdia"));

  // diário
  $("btn-refeicao").addEventListener("click", abrirRefeicao);
  $("btn-academia").addEventListener("click", () => abrirTreino("academia"));
  $("btn-tenis").addEventListener("click", () => abrirTreino("tenis"));
  $("btn-outro-treino").addEventListener("click", () => abrirTreino("outro"));
  $("r-cancelar").addEventListener("click", () => $("dlg-refeicao").close());
  $("r-salvar").addEventListener("click", () => {
    const t = $("r-texto").value.trim();
    const foto = $("r-foto").files[0] || null;
    const ed = editandoReg;
    if (!t && !foto && !(ed && ed.arquivo)) { $("r-texto").focus(); return; } // precisa de texto OU foto
    const campos = { tipo: "refeicao", refeicao: $("r-tipo").value, data: $("r-data").value || hojeISO(), texto: t };
    $("dlg-refeicao").close();
    executar(() => ed ? opEditarRegistro(ed.id, campos, foto) : opRegistrarComFoto(campos, foto, `refeição ${campos.refeicao}`));
  });
  $("btn-peso").addEventListener("click", () => abrirPeso(null));
  $("p-cancelar").addEventListener("click", () => $("dlg-peso").close());
  $("p-salvar").addEventListener("click", () => {
    const kg = Number($("p-kg").value.replace(",", ".").trim());
    if (!(kg >= 30 && kg <= 250)) { $("p-kg").focus(); return; }  // digitou errado
    const ed = editandoReg;
    const campos = { tipo: "peso", data: $("p-data").value || hojeISO(), kg: Math.round(kg * 10) / 10 };
    $("dlg-peso").close();
    executar(() => ed ? opEditarRegistro(ed.id, campos, null) : opRegistrar(campos, `peso ${campos.kg}`));
  });
  $("t-cancelar").addEventListener("click", () => $("dlg-treino").close());
  $("t-salvar").addEventListener("click", () => {
    const ed = editandoReg;
    const foto = $("t-foto").files[0] || null;
    const campos = { tipo: "treino", atividade: $("t-atividade").value, data: $("t-data").value || hojeISO(), texto: $("t-texto").value };
    $("dlg-treino").close();
    executar(() => ed ? opEditarRegistro(ed.id, campos, foto) : opRegistrarComFoto(campos, foto, `treino ${campos.atividade}`));
  });

  $("btn-salvar-config").addEventListener("click", () => executar(salvarConfig));
  $("btn-entrar").addEventListener("click", () => executar(entrarComPin));
  $("btn-face").addEventListener("click", () => executar(entrarComFace));
  $("btn-ativar-face").addEventListener("click", () => executar(ativarFace));
  $("btn-face-nao").addEventListener("click", () => { localStorage.setItem(K_FACE_NAO, "1"); $("oferta-face").hidden = true; });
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
