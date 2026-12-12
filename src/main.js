'use strict';

const { app, BrowserWindow, ipcMain, shell, net } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// O jogo farma enquanto a aba está aberta: não deixar o Chromium "dormir" as contas
// que estão em segundo plano.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// User-Agent de Chrome comum (sem "Electron/x"), para os sites não tratarem o app diferente.
app.userAgentFallback = app.userAgentFallback.replace(/\s(?:Electron|pocketpoke)\/\S+/g, '');

const ARQ_CONFIG = () => path.join(app.getPath('userData'), 'config.json');

const REGRA_PADRAO = { ativo: false, id: null, qtd: 100, limite: 0 };
function configPadrao() {
  const contas = [1, 2, 3, 4].map((n) => ({ id: `conta${n}`, nome: `Conta ${n}`, email: '' }));
  const automacao = {};
  for (const c of contas) {
    automacao[c.id] = { bola: { ...REGRA_PADRAO }, pocao: { ...REGRA_PADRAO }, revive: { ...REGRA_PADRAO, qtd: 20 } };
  }
  return { contas, automacao, ultimaAba: 'conta1' };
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
    return { ...base, ...salvo, contas, automacao };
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
  if (process.env.PP_DEBUG) {
    if (contents.getType() !== 'webview') contents.on('console-message', (e) => console.log(`[${contents.getType()}] ${e.message}`));
  }
  if (contents.getType() !== 'webview') return;

  // Ctrl+1…4 funciona mesmo com o foco dentro do jogo.
  contents.on('before-input-event', (ev, input) => {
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

ipcMain.handle('config:ler', () => lerConfig());
ipcMain.handle('config:salvar', (_ev, cfg) => { salvarConfig(cfg); return true; });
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

app.whenReady().then(criarJanela);
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!janela) criarJanela(); });
