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
  ["agenda", "📅 Agenda"],              // compromisso com dia e hora; depois do dia some sozinho
  ["agora", "🔥 Agora"],
  ["contas", "💸 Contas a pagar"],      // só lembrete: pegar o boleto e pagar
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
// Escritos pelo PC a cada 15 min (agente/atualizar.py). O app só LÊ vendas.json; em aprovacoes.json só muda o status.
const ARQ_VENDAS = "vendas.json", ARQ_APROV = "aprovacoes.json";
const ARQ_SEMANA = "semana.json"; // resumo da semana, domingo 19h30 (agente no PC)
// Finanças: financas.json (app grava) + financas_resumo.json (PC grava, faturas do cartão).
const ARQ_FIN = "financas.json", ARQ_FIN_RESUMO = "financas_resumo.json";
const ARQ_METAS = "metas.json"; // metas 2027: rotinas, marcos e marcações (o app grava)
// Teto do cartão, valor e nome da meta: NÃO ficam no código (repo público). Vêm do financas_resumo.json (privado).
const cfgFin = () => (finResumo && finResumo.config) || {};
const tetoCartao = () => Number(cfgFin().teto_cartao) || 0;
const metaValor = () => Number(cfgFin().meta_valor) || 0;
const metaNome = () => String(cfgFin().meta_nome || "Meta");
// "dinheiro" = carteira (chave antiga mantida pra não quebrar lançamentos já feitos)
const FORMAS = [["dinheiro", "💵 Carteira"], ["cofre", "🔒 Cofre"], ["pix", "🏦 Pix/débito"], ["cartao", "💳 Cartão"]];
const POTES_DINHEIRO = ["dinheiro", "cofre", "pix"];  // "pix" = saldo da conta do banco
const CATEGORIAS = [
  ["comer_fora", "🍽️ Comer fora / delivery"], ["mercado", "🛒 Mercado"], ["diarista", "🧹 Diarista"],
  ["carro", "🚗 Carro / combustível"], ["casa", "🏠 Casa / contas"], ["saude", "💊 Saúde / farmácia"],
  ["cuidados", "✂️ Cabelo / cuidados"], ["academia", "💪 Academia / esporte"], ["assinaturas", "📺 Assinaturas"],
  ["presentes", "🎁 Presentes"], ["lazer", "🎉 Lazer / viagem"], ["compras", "📦 Compras"], ["pet", "🐾 Pet"],
  ["loja", "🏪 Loja (não é meu)"], ["outros", "❓ Outros"],
];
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
let vendas = null;     // vendas.json (só leitura)
let semana = null, semanaAberta = null; // semana.json (só leitura); null = automático
let aprov = null, shaAprov = null; // aprovacoes.json
let fin = null, finResumo = null;  // financas.json / financas_resumo.json
let cotacoes = null;               // cotacoes.json (PC grava: cotação pública da cripto em R$)
let metas = null;                  // metas.json
let aba = location.hash === "#bomdia" ? "bomdia"   // veio do toque na notificação
  : ["diario", "bomdia", "vendas", "fin", "metas"].includes(localStorage.getItem(K_ABA)) ? localStorage.getItem(K_ABA)
  : localStorage.getItem(K_ABA) === "cal" && window.matchMedia("(min-width: 900px)").matches ? "cal" : "backlog";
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
  vendas = null; aprov = null; shaAprov = null; semana = null;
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
      if (aba === "cal") renderCal();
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
// Despejo: texto e/ou foto (papel, boleto, print). A foto vai pra despejos/ e o Claude lê no bom dia.
async function opDespejar(texto, foto) {
  const hora = agoraISO().slice(11, 16);
  const extra = { despejo: true, criado_as: hora };
  if (foto) {
    status("Enviando a foto…");
    const bytes = await comprimirImagem(foto, 1600); // maior que a do diário: tem texto pra ler
    const nome = `despejos/${hojeISO()}_${hora.replace(":", "")}_${novoId()}.jpg`;
    if (!(await gravarArquivo(nome, bytes, null, "despejo (iPhone): foto"))) throw new Error("Não consegui enviar a foto. Tente de novo.");
    extra.arquivo = nome;
  }
  await opAdicionar("entrada", texto || "📷 (despejo por foto)", "", null, extra);
  status("Despejado ✓ No bom dia o Claude organiza.");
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
            feito: false, criado_em: hojeISO(), feito_em: null, repete: "mensal", ...(item.hora ? { hora: item.hora } : {}) });
        }
      } else {
        d.itens = d.itens.filter((i) => !(i !== item && i.texto === item.texto && i.prazo === prox && !i.feito));
      }
    }
  }, `${feito ? "feito" : "reaberto"} - ${nome.slice(0, 50)}`);
}
function opEditar(id, texto, detalhe, prazo, secao, hora = "", repete = "") {
  return mudar((d) => {
    const item = achar(d, id);
    if (!item) return;
    if (texto.trim()) item.texto = texto.trim();
    item.detalhe = detalhe.trim();
    item.prazo = prazo || null;
    if (hora) item.hora = hora; else delete item.hora;
    if (repete && item.prazo) item.repete = repete; else delete item.repete;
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
async function comprimirImagem(arquivo, largura = 1080) {
  const bmp = await createImageBitmap(arquivo);
  const esc = Math.min(1, largura / bmp.width);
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
    txt.appendChild(el("div", cls, (item.prazo < h ? "venceu " : item.prazo === h ? "hoje " : "") + fmtData(item.prazo)
      + (item.hora ? ` às ${item.hora}` : "") + (item.repete ? " · mensal" : "")));
  } else if (item.despejo && !item.feito) {
    txt.appendChild(el("div", "prazo", `despejo ${fmtData(item.criado_em)} ${item.criado_as || ""}${item.arquivo ? " · 📷 com foto" : ""} · aguardando o Claude`));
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
    const todosPend = itens.filter((i) => !i.feito)
      .filter((i) => !(chave === "agenda" && i.prazo && i.prazo < hojeISO() && !i.repete)) // compromisso que passou
      .sort((a, b) => (a.prazo ? 0 : 1) - (b.prazo ? 0 : 1) || (a.prazo || "").localeCompare(b.prazo || "")
        || (a.hora || "").localeCompare(b.hora || ""));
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

// Item do resumo. Notícia termina com "🔗 https://...": o link vira um "abrir ↗" (só https).
function bdItem(texto) {
  const m = texto.match(/^(.*?)\s*🔗\s*(https:\/\/\S+)$/u);
  const item = el("div", "bd-item", "• " + (m ? m[1] : texto));
  if (m) {
    const a = el("a", "bd-link", "abrir ↗");
    a.href = m[2]; a.target = "_blank"; a.rel = "noopener noreferrer";
    item.append(" ", a);
  }
  return item;
}

function renderBomdia() {
  const box = $("bomdia-conteudo");
  box.replaceChildren();
  blocoAviso(box);
  blocoAprovacoes(box);
  blocoSemana(box);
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
    else if (t.startsWith("- ")) card.appendChild(bdItem(t.slice(2)));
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
// ---------- aprovar com um toque ----------
async function lerAprov() {
  const a = await lerArquivo(ARQ_APROV);
  return a ? { d: JSON.parse(a.texto), sha: a.sha } : { d: { versao: 1, itens: [] }, sha: null };
}
async function opDecidir(id, aprovado) {
  for (let t = 0; t < 4; t++) {
    const { d, sha: s } = await lerAprov();
    const it = (d.itens || []).find((x) => x.id === id);
    if (!it) throw new Error("Esse pedido não existe mais. Toque em ⟳.");
    if (it.status !== "pendente") { aprov = d; shaAprov = s; renderBomdia(); status("Já tinha sido decidido."); return; }
    it.status = aprovado ? "aprovado" : "recusado";
    it.decidido_em = agoraISO();
    const novo = await gravarArquivo(ARQ_APROV, new TextEncoder().encode(JSON.stringify(d, null, 1)), s,
      `aprovação (iPhone): ${aprovado ? "OK" : "não"} - ${it.texto.slice(0, 50)}`);
    if (novo) {
      aprov = d; shaAprov = novo; renderBomdia();
      status(aprovado ? "✅ Aprovado. O PC faz em até 15 min e te avisa." : "❌ Ok, não faço.");
      return;
    }
  }
  throw new Error("Não consegui salvar (conflito). Toque em ⟳ e tente de novo.");
}
function blocoAprovacoes(box) {
  const itens = (aprov && aprov.itens) || [];
  const pend = itens.filter((i) => i.status === "pendente");
  const ontem = new Date(Date.now() - 36 * 3600000).toISOString().slice(0, 16);
  const recentes = itens.filter((i) => i.status !== "pendente" && (i.executado_em || i.decidido_em || i.criado_em || "") >= ontem)
    .slice(-4).reverse();
  if (!pend.length && !recentes.length) return;
  box.appendChild(el("div", "secao", `✋ Precisa do seu OK (${pend.length})`));
  for (const i of pend) {
    const c = el("div", "aprov-card");
    c.appendChild(el("div", "aprov-txt", i.texto));
    if (i.detalhe) c.appendChild(el("div", "nota", i.detalhe));
    const b = el("div", "botoes");
    const nao = el("button", "", "❌ Não");
    nao.addEventListener("click", () => executar(() => opDecidir(i.id, false)));
    const sim = el("button", "primario", "✅ Pode fazer");
    sim.addEventListener("click", () => {
      if (confirm(`Confirmar: ${i.texto}?`)) executar(() => opDecidir(i.id, true));
    });
    b.append(nao, sim);
    c.appendChild(b);
    box.appendChild(c);
  }
  const ROT = { aprovado: "⏳ aprovado, o PC vai fazer", feito: "✅ feito", erro: "⚠️ não deu", recusado: "❌ você recusou", vencido: "⌛ venceu (48h)" };
  for (const i of recentes) {
    box.appendChild(el("div", "aprov-feito", `${ROT[i.status] || i.status}: ${i.texto}` + (i.resultado ? ` · ${i.resultado}` : "")));
  }
}

// texto do agente -> cartão (mesmo formato do bom dia: "## " título, "- " item)
function cartaoTexto(texto) {
  const card = el("div", "bd-card");
  for (const linha of String(texto || "").split("\n")) {
    const t = linha.trim();
    if (!t) continue;
    if (t.startsWith("## ")) card.appendChild(el("div", "bd-titulo", t.slice(3)));
    else if (t.startsWith("- ")) card.appendChild(bdItem(t.slice(2)));
    else card.appendChild(el("p", "bd-p", t));
  }
  return card;
}
function blocoSemana(box) {
  if (!semana || !semana.resumo) return;
  const g = (semana.gerado_em || "").slice(0, 10);
  if (!g || diasEntre(g, hojeISO()) > 2) return;  // mostra domingo, segunda e terça
  const dow = new Date().getDay();
  const aberto = semanaAberta === null ? dow === 0 || dow === 1 : semanaAberta;
  const b = el("button", "secao secao-btn", `${aberto ? "▾" : "▸"} 📅 Resumo da semana (${fmtData(g)})`);
  b.addEventListener("click", () => { semanaAberta = !aberto; renderBomdia(); });
  box.appendChild(b);
  if (aberto) box.appendChild(cartaoTexto(semana.resumo));
}

// ---------- aba vendas (só leitura) ----------
const fmtR = (n) => "R$ " + Number(n || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtR0 = (n) => "R$ " + Math.round(Number(n || 0)).toLocaleString("pt-BR");
function cartaoNum(rot, val, sub, cls = "") {
  const c = el("div", "placar-item" + (cls ? " " + cls : ""));
  c.append(el("div", "placar-n venda-n", val), el("div", "placar-rot", rot));
  if (sub) c.appendChild(el("div", "venda-sub", sub));
  return c;
}
function pct(a, b) { return b ? Math.round((a / b - 1) * 100) : null; }
function renderVendas() {
  const box = $("vendas-conteudo");
  box.replaceChildren();
  if (!vendas) { box.appendChild(el("p", "nota", "Ainda sem dados. O PC atualiza a cada 15 minutos, das 6h às 23h.")); return; }
  const v = vendas, g = v.gerado_em || "";
  const velho = Date.now() - new Date(g).getTime() > 2 * 3600000;
  box.appendChild(el("p", velho ? "bd-aviso" : "nota", `${velho ? "⚠️ " : "🔄 "}${v.canal} · atualizado ${g.slice(0, 10) === hojeISO() ? "hoje" : fmtData(g.slice(0, 10))} às ${g.slice(11, 16)}` + (velho ? " (PC desligado?)" : "")));

  box.appendChild(el("div", "secao", "📅 Hoje"));
  const gh = el("div", "placar");
  const ticket = v.hoje.pedidos ? v.hoje.total / v.hoje.pedidos : 0;
  gh.append(cartaoNum("vendido hoje", fmtR0(v.hoje.total), `ontem ${fmtR0(v.ontem.total)}`),
    cartaoNum("pedidos", String(v.hoje.pedidos), `ontem ${v.ontem.pedidos}`),
    cartaoNum("ticket médio", ticket ? fmtR0(ticket) : "—", v.hoje.cancelados ? `${v.hoje.cancelados} cancelado(s)` : ""));
  box.appendChild(gh);

  const m = v.mes, ma = v.mes_anterior;
  const p = pct(m.total, ma.total_mesmo_periodo);
  const proj = m.dias ? (m.total / m.dias) * new Date(Number(m.mes.slice(0, 4)), Number(m.mes.slice(5, 7)), 0).getDate() : 0;
  box.appendChild(el("div", "secao", `📆 Mês (${m.mes.slice(5, 7)}/${m.mes.slice(0, 4)}, até dia ${m.dias})`));
  const gm = el("div", "placar");
  gm.append(cartaoNum("no mês", fmtR0(m.total), `${m.pedidos} pedidos`),
    cartaoNum("vs mês passado", p === null ? "—" : `${p > 0 ? "+" : ""}${p}%`, `mesmo período: ${fmtR0(ma.total_mesmo_periodo)}`, p === null ? "" : p >= 0 ? "bom" : "ruim"),
    cartaoNum("ritmo pro mês", fmtR0(proj), `mês passado fechou ${fmtR0(ma.total)}`));
  box.appendChild(gm);

  // barras por dia do mês
  const dias = Object.entries(m.por_dia || {});
  if (dias.length) {
    const max = Math.max(...dias.map(([, x]) => x));
    const graf = el("div", "graf-mes");
    const ultimo = new Date(Number(m.mes.slice(0, 4)), Number(m.mes.slice(5, 7)), 0).getDate();
    for (let d = 1; d <= ultimo; d++) {
      const iso = `${m.mes}-${String(d).padStart(2, "0")}`;
      const val = (m.por_dia || {})[iso] || 0;
      const col = el("div", "gm-col" + (iso === hojeISO() ? " hoje" : "") + (iso > hojeISO() ? " futuro" : ""));
      const barra = el("div", "gm-barra");
      barra.style.height = `${max ? Math.max(val ? 3 : 0, Math.round((val / max) * 100)) : 0}%`;
      col.title = `${d}: ${fmtR0(val)}`;
      col.appendChild(barra);
      graf.appendChild(col);
    }
    box.appendChild(el("div", "nota", "Vendas por dia do mês (dia de hoje em destaque)"));
    box.appendChild(graf);
  }

  if ((v.top || []).length) {
    box.appendChild(el("div", "secao", "🏆 Mais vendidos do mês"));
    for (const [n, t] of v.top.entries()) {
      const c = el("div", "venda-linha");
      c.append(el("span", "venda-pos", `${n + 1}º`), el("span", "venda-tit", `${t.sku} · ${t.titulo}`), el("span", "venda-val", `${t.qtd} un`));
      box.appendChild(c);
    }
  }
  if ((v.ultimas || []).length) {
    box.appendChild(el("div", "secao", "🧾 Últimas vendas (ontem e hoje)"));
    for (const u of v.ultimas) {
      const c = el("div", "venda-linha" + (u.status === "cancelled" ? " cancelada" : ""));
      const quando = (u.quando.slice(0, 10) === hojeISO() ? "" : "ontem ") + u.quando.slice(11, 16);
      c.append(el("span", "venda-pos", quando), el("span", "venda-tit", `${u.sku || "?"} · ${u.titulo}`),
        el("span", "venda-val", u.status === "cancelled" ? "cancelada" : fmtR0(u.valor)));
      box.appendChild(c);
    }
  }
  box.appendChild(el("p", "nota", "Só o Mercado Livre por enquanto. Pra mexer em preço/promoção: pelo PC ou pelo chat do Claude."));
}

// ---------- finanças ----------
// financas.json: lançamentos que ELE faz no app (dinheiro, pix, cartão) + contagens de saldo.
// financas_resumo.json: escrito SÓ pelo PC (faturas do cartão lidas do PDF): só leitura aqui.
async function lerFin() {
  const a = await lerArquivo(ARQ_FIN);
  if (!a) return { d: { versao: 1, lancamentos: [] }, sha: null };
  const d = JSON.parse(a.texto);
  d.lancamentos = d.lancamentos || [];
  return { d, sha: a.sha };
}
async function mudarFin(fn, mensagem) {
  status("Salvando…");
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    const atual = await lerFin();
    fn(atual.d);
    atual.d.atualizado_em = agoraISO();
    const bytes = new TextEncoder().encode(JSON.stringify(atual.d, null, 2));
    const novoSha = await gravarArquivo(ARQ_FIN, bytes, atual.sha, `finanças (iPhone): ${mensagem}`);
    if (novoSha) {
      fin = atual.d;
      renderFin();
      status("Salvo ✓");
      setTimeout(() => status(""), 1500);
      return;
    }
  }
  throw new Error("Não consegui salvar (conflito). Toque em ⟳ e tente de novo.");
}
// "13,90" / "1.234,50" / "13.90" / "150" -> número. Vírgula manda; ponto só é decimal se tiver 1-2 casas depois.
function lerValor(txt) {
  let s = String(txt || "").replace(/[R$\s]/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}
const rotulo = (lista, k) => (lista.find(([x]) => x === k) || [k, k])[1];
// Saldo de um "pote" (dinheiro em casa ou a meta): última contagem + o que entrou/saiu depois dela.
function saldoPote(lanc, pote) {
  const ord = [...lanc].sort((a, b) => (a.data + (a.hora || "")).localeCompare(b.data + (b.hora || "")));
  let saldo = null;
  for (const l of ord) {
    if (l.tipo === "contagem" && l.pote === pote) { saldo = l.valor; continue; }
    if (saldo === null) continue;  // antes da 1ª contagem não dá pra saber
    if (l.tipo === "mover") {
      if (l.forma === pote) saldo -= l.valor;
      if (l.pote === pote) saldo += l.valor;
    } else if (POTES_DINHEIRO.includes(pote)) {
      if (l.forma === pote && l.tipo === "gasto") saldo -= l.valor;
      if (l.forma === pote && l.tipo === "entrada") saldo += l.valor;
      if (l.forma === pote && l.tipo === "guardar") saldo -= l.valor;
    } else if (pote === "meta") {
      if (l.tipo === "guardar") saldo += l.valor;
      if (l.tipo === "tirar_meta") saldo -= l.valor;
    }
  }
  return saldo;
}
function linhaBarra(box, rot, val, max, alerta) {
  const c = el("div", "fin-cat" + (alerta ? " alerta" : ""));
  const topo = el("div", "fin-cat-topo");
  topo.append(el("span", "", rot), el("span", "fin-cat-val", fmtR0(val)));
  const trilho = el("div", "fin-trilho"), barra = el("div", "fin-barra");
  barra.style.width = `${max ? Math.min(100, Math.round((val / max) * 100)) : 0}%`;
  trilho.appendChild(barra);
  c.append(topo, trilho);
  box.appendChild(c);
}
function renderFin() {
  const box = $("fin-conteudo");
  box.replaceChildren();
  if (!fin) { box.appendChild(el("p", "nota", "Carregando…")); return; }
  const lanc = fin.lancamentos, mes = hojeISO().slice(0, 7);
  const r = finResumo;

  // potes
  const sd = saldoPote(lanc, "dinheiro"), sc = saldoPote(lanc, "cofre"), sb = saldoPote(lanc, "pix");
  const TETO = tetoCartao();
  const gastosMes = lanc.filter((l) => l.tipo === "gasto" && l.data.slice(0, 7) === mes);
  const totMes = gastosMes.reduce((s, l) => s + l.valor, 0);
  const num = (v) => v === null ? "—" : fmtR0(v), dica = (v) => v === null ? "toque em 🔢 Contar" : "";
  box.appendChild(el("div", "secao", "💰 Saldos"));
  const g = el("div", "placar");
  g.append(cartaoNum("💵 carteira", num(sd), dica(sd)), cartaoNum("🔒 cofre", num(sc), dica(sc)), cartaoNum("🏦 conta", num(sb), dica(sb)));
  box.appendChild(g);
  // cartão: fatura fechada (a pagar) + fatura aberta (parcelas já lançadas + o que ele lançou no app depois do fechamento)
  const desde = r && r.aberta_desde;
  const futura = r && (r.futuras || [])[0];
  const noApp = desde ? lanc.filter((l) => l.tipo === "gasto" && l.forma === "cartao" && l.data >= desde).reduce((s, l) => s + l.valor, 0) : 0;
  const aberta = futura ? futura.valor + noApp : null;
  const g2 = el("div", "placar");
  // cartão com centavos (30/12): pra bater certinho com o app do banco
  g2.append(cartaoNum("💳 a pagar", r && r.proxima ? fmtR(r.proxima.valor) : "—", r && r.proxima ? `vence ${fmtData(r.proxima.vencimento).slice(0, 5)}` : "", "centavos"),
    cartaoNum("💳 fatura aberta", aberta === null ? "—" : fmtR(aberta), futura ? `${futura.mes.slice(5, 7)}/${futura.mes.slice(2, 4)} até agora` : "", "centavos"),
    cartaoNum("📆 lançado no mês", fmtR(totMes), `${gastosMes.length} gasto(s)`, "centavos"));
  box.appendChild(g2);
  const notas = [];
  if (sd !== null || sc !== null || sb !== null) notas.push(`💵+🔒+🏦 total: ${fmtR0((sd || 0) + (sc || 0) + (sb || 0))}`);
  if (futura && desde) notas.push(`fatura aberta = ${fmtR(futura.valor)} de parcelas + ${fmtR(noApp)} lançados no app desde ${fmtData(desde).slice(0, 5)}`);
  if (notas.length) box.appendChild(el("p", "nota", notas.join(" · ")));
  renderCripto(box);

  // cartão (do PC)
  if (r && r.proxima) {
    box.appendChild(el("div", "secao", "💳 Cartão (lido das faturas pelo PC)"));
    const p = r.proxima;
    const acima = TETO && p.valor > TETO;
    linhaBarra(box, `Fatura que vence ${fmtData(p.vencimento)}`, p.valor, TETO || p.valor, acima);
    if (TETO) box.appendChild(el("p", acima ? "bd-aviso" : "nota",
      acima ? `⚠️ ${fmtR0(p.valor - TETO)} acima do teto de ${fmtR0(TETO)}` : `teto ${fmtR0(TETO)}: sobram ${fmtR0(TETO - p.valor)}`));
    if ((r.futuras || []).length) {
      box.appendChild(el("p", "nota", "Próximas (o que já tem lançado, inclusive parcelas): " +
        r.futuras.map((x) => `${x.mes.slice(5, 7)}/${x.mes.slice(2, 4)} ${fmtR0(x.valor)}`).join(" · ")));
    }
  }

  // por categoria no mês (o que ele lançou)
  if (gastosMes.length) {
    box.appendChild(el("div", "secao", `📊 Lançado em ${mes.slice(5, 7)}/${mes.slice(0, 4)}, por categoria`));
    const porCat = {};
    for (const l of gastosMes) porCat[l.cat] = (porCat[l.cat] || 0) + l.valor;
    const ord = Object.entries(porCat).sort((a, b) => b[1] - a[1]);
    for (const [k, v] of ord) linhaBarra(box, rotulo(CATEGORIAS, k), v, ord[0][1], false);
    const formas = {};
    for (const l of gastosMes) formas[l.forma] = (formas[l.forma] || 0) + l.valor;
    box.appendChild(el("p", "nota", Object.entries(formas).map(([k, v]) => `${rotulo(FORMAS, k)} ${fmtR0(v)}`).join(" · ")));
  }

  // últimos lançamentos
  box.appendChild(el("div", "secao", "🧾 Últimos lançamentos (toque pra editar)"));
  const ult = [...lanc].sort((a, b) => (b.data + (b.hora || "")).localeCompare(a.data + (a.hora || ""))).slice(0, 30);
  if (!ult.length) box.appendChild(el("p", "nota", "Nada ainda. Comece com 🔢 Contar: quanto tem em dinheiro em casa e no cofre."));
  for (const l of ult) {
    const c = el("button", "venda-linha fin-linha");
    const desc = l.tipo === "contagem" ? `🔢 contagem: ${rotuloPote(l.pote)}`
      : l.tipo === "mover" ? `🔁 ${rotulo(FORMAS, l.forma)} → ${rotuloPote(l.pote)}${l.texto ? " · " + l.texto : ""}`
      : l.tipo === "guardar" ? `🎯 guardou (${metaNome()})`
      : l.tipo === "tirar_meta" ? `🎯 tirou (${metaNome()})`
      : l.tipo === "entrada" ? `➕ ${l.texto || "entrada"}`
      : `${rotulo(CATEGORIAS, l.cat)}${l.texto ? " · " + l.texto : ""}`;
    const sinal = l.tipo === "gasto" ? "−" : l.tipo === "contagem" ? "=" : l.tipo === "mover" ? "⇄" : "+";
    c.append(el("span", "venda-pos", `${fmtData(l.data).slice(0, 5)} ${l.tipo === "gasto" || l.tipo === "entrada" ? rotulo(FORMAS, l.forma).split(" ")[0] : ""}`),
      el("span", "venda-tit", desc), el("span", "venda-val" + (l.tipo === "gasto" ? "" : " fin-pos"), `${sinal} ${fmtR(l.valor)}`));
    c.addEventListener("click", () => abrirFin(l.tipo, l));
    box.appendChild(c);
  }

  // histórico das faturas (do PC)
  if (r && (r.meses || []).length) {
    box.appendChild(el("div", "secao", "📚 Faturas dos últimos meses"));
    const max = Math.max(...r.meses.map((m) => m.total));
    for (const m of [...r.meses].reverse()) linhaBarra(box, `${m.mes.slice(5, 7)}/${m.mes.slice(2, 4)}`, m.total, max, TETO && m.total > TETO);
    if (r.medias) {
      box.appendChild(el("div", "secao", "🍽️ Onde vai o cartão (média por mês)"));
      const ord = Object.entries(r.medias).sort((a, b) => b[1] - a[1]);
      for (const [k, v] of ord) linhaBarra(box, k, v, ord[0][1], false);
    }
    if (r.gerado_em) box.appendChild(el("p", "nota", `Faturas lidas pelo PC em ${fmtData(r.gerado_em.slice(0, 10))}. Mande o PDF da fatura nova pro Claude todo mês.`));
  }
}
let finTipo = "gasto", editandoFin = null;
const TITULOS_FIN = { gasto: "➖ Gasto", entrada: "➕ Entrada", guardar: "🎯 Guardar", tirar_meta: "🎯 Tirar da meta", contagem: "🔢 Contar o que tem", mover: "🔁 Mover dinheiro" };
const rotuloPote = (p) => p === "meta" ? "🎯 " + metaNome() : p === "cofre" ? "🔒 cofre" : p === "pix" ? "🏦 conta" : "💵 carteira";
function abrirFin(tipo, l) {
  finTipo = tipo; editandoFin = l || null;
  $("fin-titulo").textContent = (l ? "Editar · " : "") + TITULOS_FIN[tipo];
  $("fin-valor").value = l ? String(l.valor).replace(".", ",") : "";
  $("fin-data").value = l ? l.data : hojeISO();
  $("fin-texto").value = l ? l.texto || "" : "";
  $("fin-forma").value = l && l.forma ? l.forma : tipo === "mover" ? "cofre" : "dinheiro";
  $("fin-cat").value = l && l.cat ? l.cat : "comer_fora";
  $("fin-pote").value = l && l.pote ? l.pote : "dinheiro";
  $("fin-l-forma").hidden = !["gasto", "entrada", "guardar", "mover"].includes(tipo);
  $("fin-l-forma-rot").textContent = tipo === "mover" ? "De onde sai" : tipo === "entrada" ? "Onde entrou" : "Como pagou / de onde";
  $("fin-l-cat").hidden = tipo !== "gasto";
  $("fin-l-pote").hidden = !["contagem", "mover"].includes(tipo);
  $("fin-l-pote-rot").textContent = tipo === "mover" ? "Pra onde vai" : "O que contou";
  $("fin-l-texto").hidden = tipo === "contagem";
  $("fin-dica").textContent = tipo === "contagem" ? "Conte só esse lugar (carteira OU cofre) e digite o total. O app passa a calcular o saldo dele a partir daqui."
    : tipo === "mover" ? "ex.: tirei R$200 do cofre pra carteira (De: 🔒 Cofre → Pra: 💵 Carteira), ou saquei no caixa (De: 🏦 Pix/débito → Pra: 💵 Carteira)."
    : tipo === "guardar" ? `De onde saiu o dinheiro guardado (${metaNome()}).`
    : tipo === "entrada" ? "ex.: retirada, transferência, alguém pagou a parte dele." : "";
  $("fin-excluir").hidden = !l;
  $("dlg-fin").showModal();
  if (!l) $("fin-valor").focus();
}
function salvarFin() {
  const valor = lerValor($("fin-valor").value);
  if (!(valor >= 0 && valor < 1e6) || (finTipo !== "contagem" && !valor)) { $("fin-valor").focus(); return; }
  const campos = { tipo: finTipo, valor, data: $("fin-data").value || hojeISO() };
  if (["gasto", "entrada", "guardar", "mover"].includes(finTipo)) campos.forma = $("fin-forma").value;
  if (finTipo === "gasto") campos.cat = $("fin-cat").value;
  if (["contagem", "mover"].includes(finTipo)) campos.pote = $("fin-pote").value;
  if (finTipo === "mover" && campos.forma === campos.pote) { $("fin-pote").focus(); return; }
  if (finTipo === "mover" && !valor) { $("fin-valor").focus(); return; }
  if (finTipo !== "contagem") campos.texto = $("fin-texto").value.trim();
  const ed = editandoFin;
  $("dlg-fin").close();
  executar(() => mudarFin((d) => {
    if (ed) {
      const x = d.lancamentos.find((y) => y.id === ed.id);
      if (!x) throw new Error("Esse lançamento não existe mais. Toque em ⟳.");
      for (const k of ["forma", "cat", "pote", "texto"]) delete x[k];
      Object.assign(x, campos);
    } else {
      d.lancamentos.push({ id: novoId(), hora: agoraISO().slice(11, 16), ...campos });
    }
  }, `${ed ? "edita" : "+"} ${finTipo} ${fmtR(valor)}`));
}

// ---------- 📈 investimentos / cripto (30/12) ----------
// Ele lança só a QUANTIDADE de cada moeda (financas.json, "cripto": {"ETH": 0.12}). O PC grava a cotação
// pública em reais no cotacoes.json a cada 15 min. Nenhuma chave de corretora no app.
const fmtQtd = (n) => Number(n).toLocaleString("pt-BR", { maximumFractionDigits: 8 });
function lerQtd(txt) {
  const s = String(txt || "").trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d*\.?\d+$/.test(s)) return NaN;
  return Number(s);
}
function renderCripto(box) {
  const cart = Object.entries((fin && fin.cripto) || {}).filter(([, q]) => q > 0);
  const precos = (cotacoes && cotacoes.precos) || {};
  box.appendChild(el("div", "secao", "📈 Investimentos"));
  if (cart.length) {
    const g = el("div", "placar");
    let total = 0, temPreco = false;
    for (const [s, q] of cart.sort()) {
      const p = precos[s];
      const v = p ? q * p.brl : null;
      if (v !== null) { total += v; temPreco = true; }
      const varTxt = p ? `${p.var24h > 0 ? "+" : ""}${String(p.var24h).replace(".", ",")}% em 24h` : "sem cotação ainda";
      g.appendChild(cartaoNum(`${fmtQtd(q)} ${s}`, v === null ? "—" : fmtR(v), varTxt,
        "centavos" + (p ? (p.var24h >= 0 ? " bom" : " ruim") : "")));
    }
    if (cart.length > 1 && temPreco) g.appendChild(cartaoNum("total", fmtR(total), "", "centavos"));
    box.appendChild(g);
    if (cotacoes && cotacoes.gerado_em) {
      box.appendChild(el("p", "nota", `cotação ${cotacoes.fonte || ""} de ${fmtData(cotacoes.gerado_em.slice(0, 10)).slice(0, 5)} ${cotacoes.gerado_em.slice(11, 16)} (o PC atualiza a cada 15 min)`));
    }
  } else {
    box.appendChild(el("p", "nota", "Nenhuma moeda lançada ainda."));
  }
  const b = el("button", "link", "✏️ atualizar quanto tenho de uma moeda");
  b.addEventListener("click", () => {
    const s = (prompt("Qual moeda? (ex.: ETH, BTC, SOL)") || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(s)) return;
    const atual = (fin && fin.cripto && fin.cripto[s]) || 0;
    const q = lerQtd(prompt(`Quanto ${s} você tem hoje? (total, ex.: 0,0523). 0 tira da lista.`, atual ? String(atual).replace(".", ",") : "") || "");
    if (!(q >= 0 && q < 1e12)) return;
    executar(() => mudarFin((d) => {
      d.cripto = d.cripto || {};
      if (q > 0) d.cripto[s] = q; else delete d.cripto[s];
    }, `cripto ${s} ${q}`));
  });
  box.appendChild(b);
}

// ---------- metas 2027 (28/12) ----------
// metas.json fica SÓ no repo privado: nomes das rotinas, marcos e a poupança vêm de lá.
// Este código é público, então não tem nenhum texto pessoal aqui.
// marcas[dia][rotina] = "ok" | "nao". Rotina "dia" conta dias ✔ no mês (não sequência: um ✘ não zera nada).
async function lerMetas() {
  const a = await lerArquivo(ARQ_METAS);
  if (!a) return { d: { versao: 1, rotinas: [], marcos: [], marcas: {} }, sha: null };
  const d = JSON.parse(a.texto);
  d.rotinas = d.rotinas || []; d.marcos = d.marcos || []; d.marcas = d.marcas || {};
  return { d, sha: a.sha };
}
async function mudarMetas(fn, mensagem) {
  status("Salvando…");
  for (let tentativa = 0; tentativa < 4; tentativa++) {
    const atual = await lerMetas();
    fn(atual.d);
    atual.d.atualizado_em = agoraISO();
    const bytes = new TextEncoder().encode(JSON.stringify(atual.d, null, 2));
    const novoSha = await gravarArquivo(ARQ_METAS, bytes, atual.sha, `metas (iPhone): ${mensagem}`);
    if (novoSha) {
      metas = atual.d;
      renderMetas();
      status("Salvo ✓");
      setTimeout(() => status(""), 1500);
      return;
    }
  }
  throw new Error("Não consegui salvar (conflito). Toque em ⟳ e tente de novo.");
}
const marca = (dia, id) => (metas && metas.marcas[dia] || {})[id] || "";
// vazio → ✔ → ✘ → vazio (rotina diária); vazio ↔ ✔ (semanal/mensal)
function opMarcarMeta(dia, id, ciclo) {
  return mudarMetas((d) => {
    const m = d.marcas[dia] = d.marcas[dia] || {};
    const prox = ciclo ? { "": "ok", ok: "nao", nao: "" }[m[id] || ""] : m[id] ? "" : "ok";
    if (prox) m[id] = prox; else delete m[id];
    if (!Object.keys(m).length) delete d.marcas[dia];
  }, `${id} ${dia}`);
}
function diasDoMes(mesIso) {
  const [a, m] = mesIso.split("-").map(Number);
  const n = new Date(a, m, 0).getDate();
  return Array.from({ length: n }, (_, i) => `${mesIso}-${String(i + 1).padStart(2, "0")}`);
}
function contarMarcas(id, desde, ate) {
  let n = 0;
  for (const [dia, m] of Object.entries(metas.marcas)) if (dia >= desde && dia <= ate && m[id] === "ok") n++;
  return n;
}
function blocoRotinaDia(box, r) {
  const hoje = hojeISO(), mes = hoje.slice(0, 7);
  const dias = diasDoMes(mes);
  const ok = dias.filter((d) => marca(d, r.id) === "ok").length;
  const card = el("div", "seq-card meta-card");
  const topo = el("div", "meta-topo");
  topo.append(el("span", "seq-n", String(ok)), el("span", "seq-txt", `${r.rot}\ndias ✔ em ${MESES[Number(mes.slice(5, 7)) - 1]}`));
  const grade = el("div", "meta-grade");
  for (const d of dias) {
    const m = marca(d, r.id);
    const b = el("button", "meta-dia" + (m ? " " + m : "") + (d === hoje ? " hoje" : ""), String(Number(d.slice(8))));
    if (d > hoje) b.disabled = true;
    else b.addEventListener("click", () => executar(() => opMarcarMeta(d, r.id, true)));
    grade.appendChild(b);
  }
  card.append(topo, grade);
  if (r.dica) card.appendChild(el("p", "nota", r.dica));
  box.appendChild(card);
}
function blocoRotinaPeriodo(box, r) {
  const hoje = hojeISO();
  const ini = r.freq === "mes" ? hoje.slice(0, 7) + "-01" : segundaDaSemana(hoje);
  const n = contarMarcas(r.id, ini, hoje), alvo = Number(r.alvo) || 1;
  const feitoHoje = marca(hoje, r.id) === "ok";
  const linha = el("div", "item meta-linha" + (n >= alvo ? " feito-meta" : ""));
  const txt = el("div", "txt");
  txt.append(el("div", "", r.rot), el("div", "prazo", `${n}/${alvo} ${r.freq === "mes" ? "neste mês" : "nesta semana"}${r.dica ? " · " + r.dica : ""}`));
  // últimas 6 semanas (ou 6 meses): bolinha cheia = bateu o alvo
  const hist = el("div", "meta-hist");
  for (let i = 5; i >= 0; i--) {
    let a, b;
    if (r.freq === "mes") {
      const dt = new Date(); dt.setDate(1); dt.setMonth(dt.getMonth() - i);
      a = isoD(dt); b = isoD(new Date(dt.getFullYear(), dt.getMonth() + 1, 0));
    } else {
      a = isoD(somaDias(paraData(segundaDaSemana(hoje)), -7 * i)); b = isoD(somaDias(paraData(a), 6));
    }
    const bateu = contarMarcas(r.id, a, b) >= alvo;
    hist.appendChild(el("span", "meta-bola" + (bateu ? " ok" : "") + (i === 0 ? " atual" : "")));
  }
  txt.appendChild(hist);
  const btn = el("button", "check", feitoHoje ? "✓" : "");
  btn.title = "fiz hoje";
  btn.addEventListener("click", () => executar(() => opMarcarMeta(hoje, r.id, false)));
  const l = el("div", "linha");
  l.append(btn, txt);
  linha.appendChild(l);
  if (feitoHoje) linha.classList.add("feito-hoje");
  box.appendChild(linha);
}
function renderMetas() {
  const box = $("metas-conteudo");
  box.replaceChildren();
  if (!metas) { box.appendChild(el("p", "nota", "Carregando…")); return; }
  const hoje = hojeISO();
  const ativas = metas.rotinas.filter((r) => !r.desde || r.desde <= hoje);
  const depois = metas.rotinas.filter((r) => r.desde && r.desde > hoje);

  // números do ano
  const p = metas.poupanca;
  const pesos = diario ? pesosPorDia(diario.registros) : [];
  const ultPeso = pesos.length ? pesos[pesos.length - 1][1] : null;
  const prox = (metas.peso_marcos || []).find(([data, kg]) => data >= hoje && (ultPeso === null || ultPeso > kg));
  box.appendChild(el("div", "secao", "📈 Números do ano"));
  const g = el("div", "placar");
  if (p) g.appendChild(cartaoNum(p.nome || "poupança", fmtR0(p.guardado), p.meta ? `${Math.round((p.guardado / p.meta) * 100)}% de ${fmtR0(p.meta)}` : ""));
  g.appendChild(cartaoNum("⚖️ peso", ultPeso === null ? "—" : fmtKg(ultPeso), prox ? `meta ${prox[1]} até ${fmtData(prox[0]).slice(0, 5)}` : ""));
  if (prox && ultPeso !== null) g.appendChild(cartaoNum("falta", fmtKg(Math.max(0, ultPeso - prox[1])) + " kg", `até ${fmtData(prox[0]).slice(0, 5)}`));
  box.appendChild(g);
  if (p) {
    linhaBarra(box, `${p.nome || "poupança"}${p.atualizado ? " · atualizado " + fmtData(p.atualizado).slice(0, 5) : ""}`, p.guardado, p.meta || p.guardado, false);
    const b = el("button", "link", "✏️ atualizar quanto já tem guardado");
    b.addEventListener("click", () => {
      const v = lerValor(prompt("Quanto tem guardado hoje (total)?", String(p.guardado).replace(".", ",")) || "");
      if (!(v >= 0 && v < 1e7)) return;
      executar(() => mudarMetas((d) => { d.poupanca.guardado = v; d.poupanca.atualizado = hojeISO(); }, "poupança atualizada"));
    });
    box.appendChild(b);
  }

  // rotinas
  const diarias = ativas.filter((r) => r.freq === "dia"), periodicas = ativas.filter((r) => r.freq !== "dia");
  if (diarias.length) {
    box.appendChild(el("div", "secao", "📆 Todo dia (toque no dia: ✔ → ✘ → limpa)"));
    for (const r of diarias) blocoRotinaDia(box, r);
  }
  if (periodicas.length) {
    box.appendChild(el("div", "secao", "🔁 Rotinas (toque no círculo quando fizer)"));
    for (const r of periodicas) blocoRotinaPeriodo(box, r);
  }
  if (depois.length) box.appendChild(el("p", "nota", "Começam depois: " + depois.map((r) => `${r.rot} (${fmtData(r.desde).slice(0, 5)})`).join(" · ")));

  // marcos
  if (metas.marcos.length) {
    box.appendChild(el("div", "secao", "🏁 Marcos do ano"));
    for (const m of metas.marcos) {
      const c = el("div", "item" + (m.feito ? " feito" : ""));
      const l = el("div", "linha");
      const btn = el("button", "check", m.feito ? "✓" : "");
      btn.addEventListener("click", () => executar(() => mudarMetas((d) => {
        const x = d.marcos.find((y) => y.id === m.id);
        if (x) { x.feito = !x.feito; x.feito_em = x.feito ? hojeISO() : undefined; }
      }, `marco ${m.id}`)));
      const t = el("div", "txt");
      t.append(el("div", "", m.rot), el("div", "prazo", m.quando || ""));
      l.append(btn, t);
      c.appendChild(l);
      box.appendChild(c);
    }
  }
  if (!metas.rotinas.length && !metas.marcos.length) box.appendChild(el("p", "nota", "Sem metas ainda. Peça pro Claude preencher."));
}

// ---------- calendário (só em tela de PC; veio do dashboard local em 25/12) ----------
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const K_CAL = "bk_cal_modo";
let calModo = ["dia", "semana", "mes"].includes(localStorage.getItem(K_CAL)) ? localStorage.getItem(K_CAL) : "mes";
let calRef = null, calArrastando = null, calVirando = null;
const paraData = (s) => { const [a, m, d] = s.split("-").map(Number); return new Date(a, m - 1, d); };
const isoD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const somaDias = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const inicioSemana = (d) => somaDias(d, -d.getDay());
function horaItem(it) {
  if (it.hora) return it.hora;
  const m = `${it.texto} ${it.detalhe || ""}`.match(/\b([01]?\d|2[0-3])(?::([0-5]\d)|h([0-5]\d)?)(?![\w/])/);
  return m ? `${m[1].padStart(2, "0")}:${m[2] || m[3] || "00"}` : "";
}
function itensDoDia(s) {
  return (dados ? dados.itens : []).filter((i) => i.prazo === s)
    .sort((a, b) => (a.feito - b.feito) || (horaItem(a) || "99").localeCompare(horaItem(b) || "99"));
}
function opMudarPrazo(id, prazo) {
  return mudar((d) => {
    const it = achar(d, id);
    if (!it) return;
    it.prazo = prazo || null;
    if (!it.prazo) delete it.repete;
  }, `data - ${(achar(dados, id) || {}).texto || id}`.slice(0, 60));
}
// card arrastável; compacto = só o texto (mês)
function cardCal(it, compacto, mostrarData) {
  const atras = !it.feito && it.prazo && it.prazo < hojeISO();
  const c = el("div", `cal-card cor-${atras ? "atrasado" : it.secao}${it.feito ? " feito" : ""}${compacto ? " mini" : ""}`);
  c.draggable = true;
  c.dataset.id = it.id;
  if (!compacto) {
    const cb = el("input");
    cb.type = "checkbox"; cb.checked = !!it.feito;
    cb.addEventListener("click", (e) => { e.stopPropagation(); executar(() => opMarcar(it.id, cb.checked)); });
    c.appendChild(cb);
  }
  const h = horaItem(it);
  const t = el("span", "cal-txt", (h ? h + " · " : "") + it.texto);
  c.appendChild(t);
  if (mostrarData && it.prazo) c.appendChild(el("span", "cal-sub", (atras ? "atrasado · " : "") + fmtData(it.prazo).slice(0, 5)));
  c.title = it.detalhe || it.texto;
  c.addEventListener("click", (e) => { e.stopPropagation(); abrirDialogo(it); });
  return c;
}
function alvoSoltar(elem, prazo) { elem.dataset.soltar = prazo; return elem; }
function renderCal() {
  const box = $("cal-corpo");
  if (!box) return;
  box.replaceChildren();
  if (!dados) return;
  if (!calRef) calRef = paraData(hojeISO());
  const HOJE = hojeISO();
  document.querySelectorAll(".cal-modo").forEach((b) => b.classList.toggle("ativa", b.dataset.modo === calModo));
  if (calModo === "mes") {
    $("cal-titulo").textContent = `${MESES[calRef.getMonth()][0].toUpperCase()}${MESES[calRef.getMonth()].slice(1)} ${calRef.getFullYear()}`;
    const cab = el("div", "cal-grade cal-cab");
    DIAS.forEach((d) => cab.appendChild(el("div", "", d)));
    const grade = el("div", "cal-grade");
    const ini = new Date(calRef.getFullYear(), calRef.getMonth(), 1), fim = new Date(calRef.getFullYear(), calRef.getMonth() + 1, 0);
    for (let d = inicioSemana(ini); d <= fim || d.getDay() !== 0; d = somaDias(d, 1)) {
      const s = isoD(d), its = itensDoDia(s);
      const cel = alvoSoltar(el("div", `cal-dia${s === HOJE ? " hoje" : ""}${d.getMonth() !== calRef.getMonth() ? " fora" : ""}`), s);
      cel.appendChild(el("div", "cal-num", String(d.getDate())));
      its.slice(0, 4).forEach((it) => cel.appendChild(cardCal(it, true)));
      if (its.length > 4) cel.appendChild(el("div", "cal-mais", `+${its.length - 4} mais`));
      cel.addEventListener("click", () => { calRef = paraData(s); setCalModo("dia"); });
      grade.appendChild(cel);
    }
    box.append(cab, grade);
  } else if (calModo === "semana") {
    const ini = inicioSemana(calRef), fim = somaDias(ini, 6);
    $("cal-titulo").textContent = `${ini.getDate()} ${MESES[ini.getMonth()].slice(0, 3)} – ${fim.getDate()} ${MESES[fim.getMonth()].slice(0, 3)} ${fim.getFullYear()}`;
    const grade = el("div", "cal-grade semana");
    for (let i = 0; i < 7; i++) {
      const d = somaDias(ini, i), s = isoD(d), its = itensDoDia(s);
      const col = alvoSoltar(el("div", `cal-dia col${s === HOJE ? " hoje" : ""}`), s);
      const cab = el("button", "cal-num grande", `${DIAS[d.getDay()]} ${d.getDate()}`);
      cab.addEventListener("click", () => { calRef = d; setCalModo("dia"); });
      col.appendChild(cab);
      its.forEach((it) => col.appendChild(cardCal(it, false)));
      if (!its.length) col.appendChild(el("div", "cal-mais", "—"));
      grade.appendChild(col);
    }
    box.appendChild(grade);
  } else {
    const s = isoD(calRef), its = itensDoDia(s);
    $("cal-titulo").textContent = `${DIAS[calRef.getDay()]}, ${calRef.getDate()} de ${MESES[calRef.getMonth()]}${s === HOJE ? " (hoje)" : ""}`;
    const lista = alvoSoltar(el("div", "cal-lista-dia"), s);
    its.forEach((it) => lista.appendChild(cardCal(it, false)));
    if (!its.length) lista.appendChild(el("p", "nota", "Nada marcado pra este dia."));
    box.appendChild(lista);
    if (s === HOJE) {
      const at = dados.itens.filter((i) => !i.feito && i.prazo && i.prazo < HOJE).sort((a, b) => a.prazo.localeCompare(b.prazo));
      if (at.length) {
        box.appendChild(el("div", "secao atras", `Atrasados (${at.length})`));
        at.forEach((it) => box.appendChild(cardCal(it, false, true)));
      }
    }
    const novo = el("button", "link", "+ Adicionar tarefa neste dia");
    novo.addEventListener("click", () => { abrirDialogo(null); $("f-prazo").value = s; });
    box.appendChild(novo);
  }
  // bandeja "Sem data"
  const sem = dados.itens.filter((i) => !i.feito && !i.prazo);
  const band = alvoSoltar(el("div", "cal-bandeja"), "");
  const topo = el("div", "cal-band-topo");
  topo.append(el("b", "", `Sem data (${sem.length})`), el("span", "nota", "arraste pra um dia pra dar a data · solte aqui pra tirar a data"));
  band.appendChild(topo);
  for (const [k, rot] of SECOES) {
    const g = sem.filter((i) => i.secao === k);
    if (!g.length) continue;
    band.appendChild(el("div", "nota", `${rot} (${g.length})`));
    const gr = el("div", "cal-band-grade");
    g.forEach((it) => gr.appendChild(cardCal(it, false)));
    band.appendChild(gr);
  }
  if (!sem.length) band.appendChild(el("p", "nota", "Tudo tem data. 🎉"));
  box.appendChild(band);
}
function setCalModo(m) { calModo = m; localStorage.setItem(K_CAL, m); renderCal(); }
function moverCal(n) {
  if (!calRef) calRef = paraData(hojeISO());
  calRef = calModo === "mes" ? new Date(calRef.getFullYear(), calRef.getMonth() + n, 1) : somaDias(calRef, calModo === "semana" ? 7 * n : n);
  renderCal();
}
function ligarCalendario() {
  $("cal-ant").addEventListener("click", () => moverCal(-1));
  $("cal-prox").addEventListener("click", () => moverCal(1));
  $("cal-hoje").addEventListener("click", () => { calRef = paraData(hojeISO()); renderCal(); });
  document.querySelectorAll(".cal-modo").forEach((b) => b.addEventListener("click", () => setCalModo(b.dataset.modo)));
  const v = $("view-cal");
  const limpar = () => {
    calArrastando = null;
    clearInterval(calVirando); calVirando = null;
    v.classList.remove("arrastando");
    v.querySelectorAll(".soltar-aqui").forEach((x) => x.classList.remove("soltar-aqui"));
  };
  v.addEventListener("dragstart", (e) => {
    const c = e.target.closest(".cal-card");
    if (!c) return;
    calArrastando = c.dataset.id;
    e.dataTransfer.setData("text/plain", calArrastando);
    e.dataTransfer.effectAllowed = "move";
    setTimeout(() => v.classList.add("arrastando"), 0);
  });
  v.addEventListener("dragover", (e) => {
    const a = e.target.closest("[data-soltar]");
    if (!calArrastando || !a) return;
    e.preventDefault();
    v.querySelectorAll(".soltar-aqui").forEach((x) => { if (x !== a) x.classList.remove("soltar-aqui"); });
    a.classList.add("soltar-aqui");
  });
  v.addEventListener("drop", (e) => {
    const a = e.target.closest("[data-soltar]"), id = calArrastando;
    limpar();
    if (!a || !id) return;
    e.preventDefault();
    const it = achar(dados, id);
    if (it && (it.prazo || "") !== a.dataset.soltar) executar(() => opMudarPrazo(id, a.dataset.soltar));
  });
  // segurar o card em cima de ‹ ou › vira o período
  for (const [bid, n] of [["cal-ant", -1], ["cal-prox", 1]]) {
    const b = $(bid);
    b.addEventListener("dragover", (e) => { if (calArrastando) e.preventDefault(); });
    b.addEventListener("dragenter", () => { if (calArrastando && !calVirando) calVirando = setInterval(() => moverCal(n), 700); });
    b.addEventListener("dragleave", () => { clearInterval(calVirando); calVirando = null; });
  }
  document.addEventListener("dragend", limpar);
}

function trocarAba(nova) {
  aba = nova;
  $("view-cal").hidden = nova !== "cal";
  $("aba-cal").classList.toggle("ativa", nova === "cal");
  if (nova === "cal") renderCal();
  localStorage.setItem(K_ABA, nova);
  $("view-backlog").hidden = nova !== "backlog";
  $("view-diario").hidden = nova !== "diario";
  $("view-bomdia").hidden = nova !== "bomdia";
  $("view-vendas").hidden = nova !== "vendas";
  $("view-fin").hidden = nova !== "fin";
  $("view-metas").hidden = nova !== "metas";
  $("aba-metas").classList.toggle("ativa", nova === "metas");
  $("aba-backlog").classList.toggle("ativa", nova === "backlog");
  $("aba-diario").classList.toggle("ativa", nova === "diario");
  $("aba-bomdia").classList.toggle("ativa", nova === "bomdia");
  $("aba-vendas").classList.toggle("ativa", nova === "vendas");
  $("aba-fin").classList.toggle("ativa", nova === "fin");
  $("btn-despejar").hidden = nova !== "backlog";
  $("btn-novo").hidden = nova !== "backlog" && nova !== "cal";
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
  $("f-hora").value = item && item.hora ? item.hora : "";
  $("f-repete").checked = !!(item && item.repete === "mensal");
  $("dlg-item").showModal();
}
async function executar(acao) {
  try { await acao(); }
  catch (e) { status(e.message, true); }
}
async function carregar() {
  status("Carregando…");
  const lerJson = (c) => lerArquivo(c).then((a) => (a ? JSON.parse(a.texto) : null));
  const [r, rd, lt, bd, vd, ap, sm, fn, fr, mt, ct] = await Promise.all([lerGitHub(), lerDiario().catch(() => null),
    lerLeituras().catch(() => null), lerBomdia().catch(() => null), lerJson(ARQ_VENDAS).catch(() => null),
    lerAprov().catch(() => null), lerJson(ARQ_SEMANA).catch(() => null), lerFin().catch(() => null),
    lerJson(ARQ_FIN_RESUMO).catch(() => null), lerMetas().catch(() => null), lerJson("cotacoes.json").catch(() => null)]);
  metas = mt ? mt.d : null;
  cotacoes = ct;
  fin = fn ? fn.d : null;
  finResumo = fr;
  dados = r.d; sha = r.sha;
  if (rd) { diario = rd.d; shaDiario = rd.sha; }
  if (lt) leituras = lt;
  bomdia = bd;
  vendas = vd;
  if (ap) { aprov = ap.d; shaAprov = ap.sha; }
  semana = sm;
  render();
  renderDiario();
  renderBomdia();
  renderVendas();
  renderFin();
  renderMetas();
  if (aba === "cal") renderCal();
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
  vendas = null; aprov = null; shaAprov = null; semana = null; fin = null; finResumo = null; metas = null;
  $("vendas-conteudo").replaceChildren();
  $("metas-conteudo").replaceChildren();
  $("fin-conteudo").replaceChildren();
  $("cal-corpo").replaceChildren();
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
  $("aba-vendas").addEventListener("click", () => trocarAba("vendas"));
  $("aba-fin").addEventListener("click", () => trocarAba("fin"));
  $("aba-metas").addEventListener("click", () => trocarAba("metas"));
  $("aba-cal").addEventListener("click", () => trocarAba("cal"));
  ligarCalendario();

  // finanças
  for (const [k, r] of FORMAS) { const o = el("option", "", r); o.value = k; $("fin-forma").appendChild(o); }
  for (const [k, r] of CATEGORIAS) { const o = el("option", "", r); o.value = k; $("fin-cat").appendChild(o); }
  $("btn-fin-gasto").addEventListener("click", () => abrirFin("gasto"));
  $("btn-fin-entrada").addEventListener("click", () => abrirFin("entrada"));
  $("btn-fin-contar").addEventListener("click", () => abrirFin("contagem"));
  $("btn-fin-mover").addEventListener("click", () => abrirFin("mover"));
  $("fin-cancelar").addEventListener("click", () => $("dlg-fin").close());
  $("fin-salvar").addEventListener("click", salvarFin);
  $("fin-excluir").addEventListener("click", () => {
    const ed = editandoFin;
    if (!ed || !confirm("Excluir este lançamento?")) return;
    $("dlg-fin").close();
    executar(() => mudarFin((d) => { d.lancamentos = d.lancamentos.filter((x) => x.id !== ed.id); }, "exclui lançamento"));
  });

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
    $("d-foto").value = "";
    $("dlg-despejo").showModal();
    $("d-texto").focus();
  });
  $("d-cancelar").addEventListener("click", () => $("dlg-despejo").close());
  $("d-salvar").addEventListener("click", () => {
    const t = $("d-texto").value.trim();
    const foto = $("d-foto").files[0] || null;
    if (!t && !foto) { $("d-texto").focus(); return; }  // precisa de texto OU foto
    $("dlg-despejo").close();
    executar(() => opDespejar(t, foto));
  });
  $("f-cancelar").addEventListener("click", () => $("dlg-item").close());
  $("f-salvar").addEventListener("click", () => {
    const texto = $("f-texto").value, detalhe = $("f-detalhe").value, secao = $("f-secao").value, prazo = $("f-prazo").value;
    if (!texto.trim()) { $("f-texto").focus(); return; }
    const hora = $("f-hora").value, repete = $("f-repete").checked && prazo ? "mensal" : "";
    $("dlg-item").close();
    const extra = { ...(hora ? { hora } : {}), ...(repete ? { repete } : {}) };
    executar(() => editandoId ? opEditar(editandoId, texto, detalhe, prazo, secao, hora, repete)
      : opAdicionar(secao, texto, detalhe, prazo, extra));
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
