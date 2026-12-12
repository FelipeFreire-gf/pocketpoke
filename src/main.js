'use strict';

const { app, BrowserWindow, ipcMain, shell, net, dialog, powerMonitor, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { criarAuth } = require('./auth');

// O jogo farma enquanto a aba está aberta: não deixar o Chromium "dormir" as contas
// que estão em segundo plano.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// User-Agent de Chrome comum (sem "Electron/x"), para os sites não tratarem o app diferente.
app.userAgentFallback = app.userAgentFallback.replace(/\s(?:Electron|pocketpoke)\/\S+/g, '');

const ARQ_CONFIG = () => path.join(app.getPath('userData'), 'config.json');

const DESCANSO_PADRAO = { ativo: true, minutos: 10, aoSuspender: true };
const REGRA_PADRAO = { ativo: false, id: null, qtd: 100, limite: 0 };
function configPadrao() {
  const contas = [1, 2, 3, 4].map((n) => ({ id: `conta${n}`, nome: `Conta ${n}`, email: '' }));
  const automacao = {};
  for (const c of contas) {
    automacao[c.id] = { bola: { ...REGRA_PADRAO }, pocao: { ...REGRA_PADRAO }, revive: { ...REGRA_PADRAO, qtd: 20 } };
  }
  return { contas, automacao, ultimaAba: 'conta1', descanso: { ...DESCANSO_PADRAO } };
}

function lerConfig() {
  const base = configPadrao();
  try {
    const salvo = JSON.parse(fs.readFileSync(ARQ_CONFIG(), 'utf8'));
    const contas = base.contas.map((c, i) => ({ ...c, ...(salvo.contas?.[i] ?? {}), id: c.id }));
    const automacao = {};
    for (const c of contas) {
      const s = salvo.automacao?.[c.id] ?? {};
      automacao[c.id] = {
        bola: { ...base.automacao[c.id].bola, ...s.bola },
        pocao: { ...base.automacao[c.id].pocao, ...s.pocao },
        revive: { ...base.automacao[c.id].revive, ...s.revive },
      };
    }
    const descanso = { ...DESCANSO_PADRAO, ...(salvo.descanso ?? {}) };
    return { ...base, ...salvo, contas, automacao, descanso };
  } catch {
    return base;
  }
}

function salvarConfig(cfg) {
  fs.mkdirSync(path.dirname(ARQ_CONFIG()), { recursive: true });
  const tmp = `${ARQ_CONFIG()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
  fs.renameSync(tmp, ARQ_CONFIG());
}

// Logins por OAuth precisam de uma janela "de verdade" com window.opener.
const HOSTS_LOGIN = [/(^|\.)accounts\.google\.com$/, /(^|\.)discord\.com$/, /(^|\.)challenges\.cloudflare\.com$/];
const ehLogin = (url) => {
  try { return HOSTS_LOGIN.some((re) => re.test(new URL(url).hostname)); } catch { return false; }
};

let janela = null;

function criarJanela() {
  janela = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1000,
    minHeight: 600,
    backgroundColor: '#14161c',
    title: 'PocketPoke',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'ui', 'icone.png'),
    webPreferences: {
      preload: path.join(__dirname, 'host-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });

  // Segurança: toda webview criada pela interface roda sem Node e sandboxada.
  janela.webContents.on('will-attach-webview', (_ev, prefs, params) => {
    delete prefs.preloadURL;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.backgroundThrottling = false;
    // Só a aba do jogo recebe o preload de automação.
    if (params.src && /^https:\/\/pokeidle\.io\/app/.test(params.src)) {
      prefs.preload = path.join(__dirname, 'game-preload.js');
    } else {
      delete prefs.preload;
    }
  });

  janela.loadFile(path.join(__dirname, 'ui', 'index.html'));
  janela.on('closed', () => { janela = null; });
}

app.on('web-contents-created', (_ev, contents) => {
  // Qualquer tecla, clique ou movimento do mouse no app (inclusive dentro do jogo) conta como atividade.
  contents.on('input-event', () => { ultimaAtividade = Date.now(); });
  if (process.env.PP_DEBUG) {
    if (contents.getType() !== 'webview') contents.on('console-message', (e) => console.log(`[${contents.getType()}] ${e.message}`));
  }
  if (contents.getType() !== 'webview') return;

  // O Google não deixa fazer login dentro de apps. Quando o jogo vai para o login do Google,
  // o app cancela e faz o login pelo navegador padrão do usuário (ver "importar login" abaixo).
  contents.on('will-navigate', (ev, urlAntigo) => {
    const url = ev.url ?? urlAntigo;
    if (/^https:\/\/pokeidle\.io\/auth\/google\b/.test(String(url))) {
      ev.preventDefault();
      janela?.webContents.send('importar:pedido', { wcId: contents.id });
    }
  });

  // Ctrl+1…4 funciona mesmo com o foco dentro do jogo.
  contents.on('before-input-event', (ev, input) => {
    // Com o app bloqueado (login ou tela de descanso) nenhuma tecla chega às páginas.
    if (travado()) { ev.preventDefault(); return; }
    if (input.type === 'keyDown' && input.control && !input.alt && /^[1-4]$/.test(input.key)) {
      ev.preventDefault();
      janela?.webContents.send('atalho-conta', Number(input.key));
    }
  });

  contents.setWindowOpenHandler(({ url }) => {
    if (!/^https?:/i.test(url)) return { action: 'deny' };
    if (ehLogin(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          webPreferences: { session: contents.session, sandbox: true, contextIsolation: true },
        },
      };
    }
    // Qualquer outra página (ex.: site de votação) vira uma aba dentro da conta que a abriu.
    janela?.webContents.send('abrir-pagina', { wcId: contents.id, url });
    return { action: 'deny' };
  });
});

ipcMain.handle('config:ler', () => {
  if (!autenticado) throw new Error('Faça login primeiro.');
  return lerConfig();
});
ipcMain.handle('config:salvar', (_ev, cfg) => {
  if (!autenticado) throw new Error('Faça login primeiro.');
  salvarConfig(cfg);
  descanso = { ...DESCANSO_PADRAO, ...(cfg?.descanso ?? {}) };
  return true;
});

// ---------------------------------------------------------------------------
// Login do app e tela de descanso
// ---------------------------------------------------------------------------
let autenticado = false;
let bloqueado = false;
let descanso = { ...DESCANSO_PADRAO };
let ultimaAtividade = Date.now();
const travado = () => !autenticado || bloqueado;

let auth = null;
const pegarAuth = () => (auth ??= criarAuth({
  pastaDados: app.getPath('userData'),
  async escolherArquivoParaSalvar(nome) {
    const r = await dialog.showSaveDialog(janela, {
      title: 'Salvar arquivo de recuperação',
      defaultPath: path.join(app.getPath('documents'), nome),
      buttonLabel: 'Salvar',
      filters: [{ name: 'Recuperação do PocketPoke', extensions: ['ppkey'] }],
    });
    return r.canceled ? null : r.filePath;
  },
  async escolherArquivoParaAbrir() {
    const r = await dialog.showOpenDialog(janela, {
      title: 'Selecione o arquivo de recuperação',
      properties: ['openFile'],
      filters: [{ name: 'Recuperação do PocketPoke', extensions: ['ppkey'] }, { name: 'Todos os arquivos', extensions: ['*'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  },
}));

// Erros viram { ok: false, erro } para a interface mostrar a mensagem limpa.
function rotaAuth(canal, fn) {
  ipcMain.handle(canal, async (_ev, dados) => {
    try { return await fn(dados ?? {}); } catch (e) { return { ok: false, erro: e.message, esperarMs: e.esperarMs ?? 0 }; }
  });
}

function aoEntrar(r) {
  ultimaAtividade = Date.now();
  autenticado = true;
  bloqueado = false;
  descanso = lerConfig().descanso;
  return r;
}

rotaAuth('auth:status', () => pegarAuth().status());
rotaAuth('auth:cadastrar', async (d) => aoEntrar(await pegarAuth().cadastrar(d)));
rotaAuth('auth:entrar', async (d) => aoEntrar(await pegarAuth().entrar(d)));
rotaAuth('auth:recuperar', async (d) => aoEntrar(await pegarAuth().recuperar(d)));
rotaAuth('auth:desbloquear', async ({ senha }) => {
  if (!autenticado) throw new Error('Faça login primeiro.');
  const r = await pegarAuth().conferir(senha);
  bloqueado = false;
  ultimaAtividade = Date.now();
  return r;
});
rotaAuth('auth:trocarSenha', async (d) => {
  if (travado()) throw new Error('Desbloqueie o app primeiro.');
  return pegarAuth().trocarSenha(d);
});
rotaAuth('auth:novoArquivo', async (d) => {
  if (travado()) throw new Error('Desbloqueie o app primeiro.');
  return pegarAuth().novoArquivoRecuperacao(d);
});
ipcMain.handle('descanso:bloquear', () => { bloquear(); return true; });

// ---------------------------------------------------------------------------
// Importar login do navegador (login com Google)
//
// O usuário entra no jogo pelo navegador padrão e clica no favorito "Enviar para o
// PocketPoke". O favorito leva a aba até http://127.0.0.1:PORTA_LOGIN/pocketpoke/login
// com a sessão do jogo. Esse receptor só fica ligado enquanto há uma importação que o
// usuário iniciou, só aceita conexões do próprio computador e desliga ao receber.
// ---------------------------------------------------------------------------
const PORTA_LOGIN = 47831;
const VALIDADE_IMPORTACAO_MS = 15 * 60_000;
let importacao = null; // { contaId, ate, servidor, timer }

function lerLoginRecebido(dadoB64) {
  try {
    const bruto = JSON.parse(Buffer.from(String(dadoB64), 'base64').toString('utf8'));
    const sessao = JSON.parse(bruto.sessao);
    const nickOk = typeof sessao?.nick === 'string' && sessao.nick.length >= 1 && sessao.nick.length <= 40;
    const tokenOk = typeof sessao?.token === 'string' && sessao.token.length >= 8 && sessao.token.length <= 8192;
    if (!nickOk || !tokenOk) return { erro: 'O favorito não enviou um login válido do jogo. Entre no jogo e clique de novo.' };
    const dispositivo = /^[a-zA-Z0-9-]{8,64}$/.test(bruto.dispositivo ?? '') ? bruto.dispositivo : null;
    return { nick: sessao.nick, sessao: bruto.sessao, dispositivo };
  } catch {
    return { erro: 'Não consegui ler o login enviado. Clique no favorito de novo.' };
  }
}

const escaparHtml = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function paginaResposta(titulo, texto, ok) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>PocketPoke</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#14161c;color:#e7e9ee;font-family:system-ui,sans-serif}
.c{background:#1b1e26;border:1px solid #2e3340;border-radius:14px;padding:28px 32px;max-width:440px;text-align:center}
h1{font-size:20px;margin:0 0 10px;color:${ok ? '#3ecf8e' : '#ff6b6b'}}p{color:#9aa1b1;line-height:1.5;margin:0}b{color:#f5c542}</style></head>
<body><div class="c"><h1>${escaparHtml(titulo)}</h1><p>${texto}</p></div></body></html>`;
}

function encerrarImportacao() {
  if (!importacao) return;
  clearTimeout(importacao.timer);
  importacao.servidor?.close();
  importacao.servidor?.closeAllConnections?.();
  importacao = null;
}

function abrirReceptor(contaId) {
  return new Promise((resolve) => {
    const servidor = http.createServer((req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${PORTA_LOGIN}`);
      const responder = (status, html) => {
        res.writeHead(status, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
      };
      if (url.pathname === '/pocketpoke/ok') {
        responder(200, paginaResposta('Login enviado!', 'Pode fechar esta aba e voltar ao <b>PocketPoke</b>.', true));
        return;
      }
      if (url.pathname !== '/pocketpoke/login' || req.method !== 'GET') { responder(404, paginaResposta('Não encontrado', '', false)); return; }
      if (!importacao || importacao.contaId !== contaId) {
        responder(410, paginaResposta('O PocketPoke não está esperando um login', 'No app, clique em <b>Login Google</b> na conta e tente de novo.', false));
        return;
      }
      const r = lerLoginRecebido(url.searchParams.get('d') ?? '');
      if (r.erro) {
        janela?.webContents.send('importar:erro', { contaId, erro: r.erro });
        responder(400, paginaResposta('Não deu certo', escaparHtml(r.erro), false));
        return;
      }
      janela?.webContents.send('importar:recebido', { contaId, ...r });
      // Redireciona para uma página sem o login no endereço.
      res.writeHead(303, { Location: '/pocketpoke/ok', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      res.end();
      setTimeout(encerrarImportacao, 3_000);
    });
    servidor.on('error', (e) => resolve({ erro: e.code === 'EADDRINUSE'
      ? `A porta ${PORTA_LOGIN} já está em uso por outro programa. Feche-o e tente de novo.`
      : `Não consegui preparar o recebimento do login (${e.code ?? e.message}).` }));
    servidor.listen(PORTA_LOGIN, '127.0.0.1', () => resolve({ servidor }));
  });
}

ipcMain.handle('importar:iniciar', async (_ev, { contaId, abrirNavegador }) => {
  if (travado()) return { ok: false, erro: 'Desbloqueie o app primeiro.' };
  contaId = String(contaId);
  if (!importacao || importacao.contaId !== contaId) {
    encerrarImportacao();
    const r = await abrirReceptor(contaId);
    if (r.erro) return { ok: false, erro: r.erro };
    importacao = { contaId, servidor: r.servidor };
  }
  clearTimeout(importacao.timer);
  importacao.timer = setTimeout(() => {
    janela?.webContents.send('importar:expirou', { contaId });
    encerrarImportacao();
  }, VALIDADE_IMPORTACAO_MS);
  if (abrirNavegador) shell.openExternal('https://pokeidle.io/app');
  return { ok: true };
});
ipcMain.handle('importar:cancelar', () => { encerrarImportacao(); return true; });
ipcMain.handle('importar:copiar', (_ev, texto) => { clipboard.writeText(String(texto)); return true; });

// ---------------------------------------------------------------------------
// Atualização automática (releases do GitHub). Baixa em segundo plano e avisa a interface.
// ---------------------------------------------------------------------------
let atualizador = null;
function iniciarAtualizacoes() {
  if (!app.isPackaged) return;
  try {
    ({ autoUpdater: atualizador } = require('electron-updater'));
  } catch { return; }
  atualizador.autoDownload = true;
  atualizador.autoInstallOnAppQuit = true;
  atualizador.on('update-downloaded', (info) => {
    janela?.webContents.send('atualizacao:pronta', { versao: info?.version ?? '' });
  });
  atualizador.on('error', () => { /* sem internet ou release sem arquivos: tenta de novo depois */ });
  const verificar = () => atualizador.checkForUpdates().catch(() => {});
  setTimeout(verificar, 10_000);
  setInterval(verificar, 6 * 60 * 60_000).unref?.();
}
ipcMain.handle('atualizacao:instalar', () => { atualizador?.quitAndInstall(); return true; });
ipcMain.handle('app:versao', () => app.getVersion());

function bloquear() {
  if (!autenticado || bloqueado) return;
  bloqueado = true;
  janela?.webContents.send('descanso:bloquear');
}

// Inatividade: tempo sem teclado/mouse no app (o jogo continua rodando por trás).
// Medimos dentro do app porque a inatividade do sistema não funciona em todo Linux (ex.: Wayland).
setInterval(() => {
  if (!autenticado || bloqueado || !descanso.ativo) return;
  const minutos = Math.max(1, Number(descanso.minutos) || 10);
  if (Date.now() - ultimaAtividade >= minutos * 60_000) bloquear();
}, 5_000).unref?.();
ipcMain.handle('app:abrirExterno', (_ev, url) => {
  if (/^https?:\/\//i.test(String(url))) return shell.openExternal(url);
  return false;
});

// ---------------------------------------------------------------------------
// Dados do precificador (baixados e guardados em cache em userData/cache)
// ---------------------------------------------------------------------------
const URL_VENDAS = 'https://briaoale.github.io/tools/precos.json';
const URLS_ESPECIES = [
  'https://pokeidle.io/assets/creatures.json',
  'https://pokeidle.io/assets/creatures-novos.json',
  'https://pokeidle.io/assets/creatures-formas.json',
  'https://pokeidle.io/assets/creatures-outland-novos.json',
];
const VALIDADE_VENDAS_MS = 3 * 60 * 60 * 1000;
const VALIDADE_ESPECIES_MS = 24 * 60 * 60 * 1000;
const arqCache = (nome) => path.join(app.getPath('userData'), 'cache', nome);

async function baixarJson(url) {
  const r = await net.fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

// Lê do cache se estiver fresco; senão baixa. Se o download falhar, usa o cache antigo.
async function comCache(nome, validadeMs, forcar, baixar) {
  const arq = arqCache(nome);
  let idade = Infinity;
  try { idade = Date.now() - fs.statSync(arq).mtimeMs; } catch {}
  if (!forcar && idade < validadeMs) return JSON.parse(fs.readFileSync(arq, 'utf8'));
  try {
    const dados = await baixar();
    fs.mkdirSync(path.dirname(arq), { recursive: true });
    fs.writeFileSync(`${arq}.tmp`, JSON.stringify(dados));
    fs.renameSync(`${arq}.tmp`, arq);
    return dados;
  } catch (e) {
    if (idade < Infinity) return JSON.parse(fs.readFileSync(arq, 'utf8'));
    throw e;
  }
}

ipcMain.handle('dados:vendas', (_ev, forcar) =>
  comCache('vendas.json', VALIDADE_VENDAS_MS, !!forcar, () => baixarJson(URL_VENDAS)));

ipcMain.handle('dados:especies', () =>
  comCache('especies.json', VALIDADE_ESPECIES_MS, false, async () => {
    const lista = [];
    for (const url of URLS_ESPECIES) {
      try {
        const j = await baixarJson(url);
        for (const c of j.creatures ?? []) lista.push([c.pokeId, c.name]);
      } catch (e) {
        if (url === URLS_ESPECIES[0]) throw e; // o catálogo principal é obrigatório
      }
    }
    return lista;
  }));

app.whenReady().then(() => {
  criarJanela();
  iniciarAtualizacoes();
  const aoSairDoPc = () => { if (descanso.aoSuspender) bloquear(); };
  powerMonitor.on('lock-screen', aoSairDoPc);
  powerMonitor.on('suspend', aoSairDoPc);
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!janela) criarJanela(); });
