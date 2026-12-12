'use strict';

const { app, BrowserWindow, ipcMain, shell, net, dialog, powerMonitor } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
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
  const aoSairDoPc = () => { if (descanso.aoSuspender) bloquear(); };
  powerMonitor.on('lock-screen', aoSairDoPc);
  powerMonitor.on('suspend', aoSairDoPc);
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!janela) criarJanela(); });
