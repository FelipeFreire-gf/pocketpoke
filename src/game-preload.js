'use strict';

// Preload da aba do jogo (pokeidle.io/app). Roda num "mundo isolado"; o gancho que
// observa o WebSocket do jogo é injetado no mundo principal antes dos scripts da página.

const { contextBridge, ipcRenderer } = require('electron');

const CANAL = '__pocketpoke__';

// ---------------------------------------------------------------------------
// Código que roda DENTRO da página do jogo. Precisa ser autocontido.
// ---------------------------------------------------------------------------
function ganchoDoJogo(CANAL) {
  const Original = window.WebSocket;
  const st = {
    ws: null,
    bolas: [],          // [{ id, nome, preco }]
    itens: [],          // [{ id, nome, preco, categoria: 'heal'|'revive' }]
    balls: {},
    items: {},
    gold: 0,
    nick: null,
    regras: null,       // { bola, pocao, revive }
    controle: {},       // por regra: { ultima, falhas, semOuroAvisado }
    ultimoResumo: 0,
    timerResumo: null,
  };

  const emitir = (tipo, dados) => {
    try { window.postMessage({ [CANAL]: 'jogo', tipo, dados }, location.origin); } catch {}
  };

  function resumo() {
    return {
      nick: st.nick,
      gold: st.gold,
      conectado: !!st.ws && st.ws.readyState === 1,
      bolas: st.bolas.map((b) => ({ ...b, tem: Number(st.balls?.[b.id] ?? 0) })),
      itens: st.itens.map((i) => ({ ...i, tem: Number(st.items?.[i.id] ?? 0) })),
    };
  }

  function emitirResumo() {
    const agora = Date.now();
    if (agora - st.ultimoResumo >= 1000) {
      st.ultimoResumo = agora;
      emitir('estado', resumo());
    } else if (!st.timerResumo) {
      st.timerResumo = setTimeout(() => { st.timerResumo = null; emitirResumo(); }, 1000);
    }
  }

  async function carregarItens() {
    try {
      const r = await fetch('/assets/items.json', { cache: 'no-store' });
      const j = await r.json();
      st.itens = (j.items ?? [])
        .filter((i) => (i.category === 'heal' || i.category === 'revive') && Number(i.npcPrice) > 0)
        .map((i) => ({ id: i.id, nome: i.name, preco: Number(i.npcPrice), categoria: i.category }))
        .sort((a, b) => a.preco - b.preco);
      emitirResumo();
    } catch (e) {
      emitir('log', { nivel: 'erro', msg: `Não consegui ler o catálogo de itens: ${e?.message ?? e}` });
    }
  }

  function aplicarEstado(e) {
    if (!e || typeof e !== 'object') return;
    // O servidor manda só os campos de topo que mudaram; quando vem, vem inteiro.
    if ('balls' in e) st.balls = e.balls ?? {};
    if ('items' in e) st.items = e.items ?? {};
    if ('gold' in e) st.gold = Number(e.gold) || 0;
    if (e.nick) st.nick = e.nick;
    mesclarPokemons(e);
    emitirResumo();
    avaliar();
  }

  // ---- Pokémon da conta (para o precificador) ----
  // O servidor manda a lista inteira ("pokemons") ou só mudanças (pkMud / pkParcial / pkFora).
  st.pokemons = new Map();
  function mesclarPokemons(e) {
    if (e.cheio || Array.isArray(e.pokemons)) st.pokemons = new Map((e.pokemons ?? []).map((k) => [k.id, k]));
    for (const k of e.pkMud ?? []) st.pokemons.set(k.id, k);
    for (const r of e.pkParcial ?? []) {
      const atual = st.pokemons.get(r?.id);
      if (atual) st.pokemons.set(r.id, { ...atual, ...r });
    }
    for (const id of e.pkFora ?? []) st.pokemons.delete(id);
  }

  // Catálogo de espécies e fórmula de nota: usamos os arquivos públicos do próprio jogo,
  // para a nota sair igual à que o jogo mostra.
  let catalogoNota = null;
  function carregarCatalogoNota() {
    catalogoNota ??= (async () => {
      const ler = (url) => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const [modNota, modMegas, modLinhagem, ...arqs] = await Promise.all([
        import('/shared/nota-pokemon.mjs'),
        import('/shared/megas.mjs'),
        import('/shared/linhagem-nota.mjs'),
        ler('/assets/creatures.json'), ler('/assets/creatures-novos.json'),
        ler('/assets/creatures-formas.json'), ler('/assets/creatures-outland-novos.json'),
        ler('/assets/creatures-audit-overrides.json'),
      ]);
      const ajustes = arqs.pop();
      const especies = new Map();
      for (const a of arqs) for (const c of a?.creatures ?? []) especies.set(c.pokeId, { ...c });
      const STATS = ['baseHp', 'baseAtk', 'baseDef', 'baseSpAtk', 'baseSpDef', 'baseSpeed'];
      for (const o of ajustes?.overrides ?? []) {
        const c = especies.get(o.pokeId);
        if (c) for (const k of STATS) if (typeof o[k] === 'number') c[k] = o[k];
      }
      // Megas e a "linhagem" da nota (evolução anterior garante nota mínima), como o jogo faz.
      const lista = [...especies.values()];
      try {
        for (const m of modMegas.criarEspeciesMega(lista)) { lista.push(m); especies.set(m.pokeId, m); }
      } catch {}
      try {
        modLinhagem.anotarLinhagemDaNota(lista, (id) => especies.get(id), modMegas.elosMegaDaNota(lista));
      } catch {}
      return { modNota, especies };
    })();
    catalogoNota.catch(() => { catalogoNota = null; });
    return catalogoNota;
  }

  const ligado = (v) => v === true || v === 'true' || v === 1;

  async function listarPokemons() {
    try {
      const { modNota, especies } = await carregarCatalogoNota();
      const lista = [];
      for (const pk of st.pokemons.values()) {
        const esp = especies.get(pk.speciesId);
        let nota = null;
        try { nota = modNota.notaDePokemon(pk, esp ?? null); } catch {}
        const nome = esp?.name ?? `#${pk.speciesId}`;
        const refino = pk.refino && Object.values(pk.refino).some((v) => Number(v) > 0);
        lista.push({
          id: pk.id,
          speciesId: pk.speciesId,
          nome,
          apelido: pk.nickname ?? pk.apelido ?? null,
          level: Number(pk.level) || 1,
          shiny: !!pk.shiny,
          mega: /^Mega /i.test(nome),
          zmove: !!(pk.tmElemental ?? pk.tm_elemental) && pk.zmoveInicial !== true,
          aoe: ligado(pk.tmAoe ?? pk.tm_aoe),
          refined: !!refino,
          nota: Number.isFinite(nota) ? nota : null,
        });
      }
      emitir('pokemons', { lista });
    } catch (e) {
      emitir('pokemons', { lista: [], erro: String(e?.message ?? e) });
    }
  }

  function aoMensagem(dados) {
    if (typeof dados !== 'string') return;
    const ehWelcome = dados.includes('"t":"welcome"');
    if (!ehWelcome && !dados.includes('"t":"estado"')) return;
    let m;
    try { m = JSON.parse(dados); } catch { return; }
    if (m.t === 'welcome') {
      st.bolas = (m.catalogoBolas ?? [])
        .filter((b) => b.compravel && Number(b.priceGold) > 0)
        .map((b) => ({ id: b.id, nome: b.nome, preco: Number(b.priceGold) }))
        .sort((a, b) => a.preco - b.preco);
      aplicarEstado(m.estado);
    } else if (m.t === 'estado') {
      aplicarEstado(m.estado);
    }
  }

  function comprar(kind, id, qty) {
    if (!st.ws || st.ws.readyState !== 1) return false;
    st.ws.send(JSON.stringify({ t: 'shop.buy', kind, id, qty }));
    return true;
  }

  const ROTULO = { bola: 'Pokébola', pocao: 'Poção', revive: 'Revive' };

  function avaliar() {
    if (!st.regras || !st.ws || st.ws.readyState !== 1) return;
    for (const chave of ['bola', 'pocao', 'revive']) {
      const r = st.regras[chave];
      if (!r?.ativo || r.id == null || !(Number(r.qtd) > 0)) continue;

      const ctl = (st.controle[chave] ??= { ultima: 0, falhas: 0, semOuroAvisado: false });
      const kind = chave === 'bola' ? 'ball' : 'item';
      const lista = chave === 'bola' ? st.bolas : st.itens;
      const alvo = lista.find((x) => String(x.id) === String(r.id));
      if (!alvo) continue; // catálogo ainda não chegou

      const tem = Number((kind === 'ball' ? st.balls : st.items)?.[alvo.id] ?? 0);
      const limite = Math.max(0, Number(r.limite) || 0);
      if (tem > limite) { ctl.falhas = 0; ctl.semOuroAvisado = false; continue; }

      // Espera entre tentativas, dobrando se a compra anterior não surtiu efeito.
      const espera = Math.min(60_000, 6_000 * 2 ** ctl.falhas);
      const agora = Date.now();
      if (agora - ctl.ultima < espera) continue;

      let qty = Math.min(9999, Math.floor(Number(r.qtd)));
      const podePagar = Math.floor(st.gold / alvo.preco);
      if (podePagar < qty) {
        if (podePagar < 1) {
          if (!ctl.semOuroAvisado) {
            ctl.semOuroAvisado = true;
            emitir('log', { nivel: 'aviso', msg: `${ROTULO[chave]}: sem coins para comprar ${alvo.nome} (${alvo.preco} cada).` });
          }
          continue;
        }
        qty = podePagar;
      }

      ctl.ultima = agora;
      if (comprar(kind, alvo.id, qty)) {
        if (ctl.falhas < 4) ctl.falhas++;
        emitir('log', { nivel: 'compra', msg: `${ROTULO[chave]}: comprou ${qty}× ${alvo.nome} (tinha ${tem}).` });
      }
    }
  }

  class WebSocketObservado extends Original {
    constructor(url, protocolos) {
      super(url, protocolos);
      let mesmoHost = false;
      try { mesmoHost = new URL(url, location.href).host === location.host; } catch {}
      if (!mesmoHost) return;
      st.ws = this;
      this.addEventListener('message', (ev) => aoMensagem(ev.data));
      this.addEventListener('open', () => emitirResumo());
      this.addEventListener('close', () => { if (st.ws === this) st.ws = null; emitirResumo(); });
    }
  }
  window.WebSocket = WebSocketObservado;

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d[CANAL] !== 'app') return;
    if (d.tipo === 'regras') {
      st.regras = d.dados;
      for (const c of Object.values(st.controle)) { c.ultima = 0; c.falhas = 0; c.semOuroAvisado = false; }
      avaliar();
    } else if (d.tipo === 'pedirPokemons') {
      listarPokemons();
    } else if (d.tipo === 'pedirEstado') {
      emitir('estado', resumo());
    }
  });

  // Reavalia de tempos em tempos (cobre o caso de ganhar coins depois de ficar sem).
  setInterval(avaliar, 5_000);
  carregarItens();
}

// ---------------------------------------------------------------------------
// Mundo isolado: ponte entre a página do jogo e a interface do app.
// ---------------------------------------------------------------------------
if (location.hostname === 'pokeidle.io') {
  try {
    contextBridge.executeInMainWorld({ func: ganchoDoJogo, args: [CANAL] });
  } catch (e) {
    ipcRenderer.sendToHost('jogo', 'log', { nivel: 'erro', msg: `Falha ao instalar automação: ${e.message}` });
  }

  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d[CANAL] !== 'jogo') return;
    ipcRenderer.sendToHost('jogo', d.tipo, d.dados);
  });

  const paraPagina = (tipo, dados) => window.postMessage({ [CANAL]: 'app', tipo, dados }, location.origin);
  ipcRenderer.on('regras', (_ev, regras) => paraPagina('regras', regras));
  ipcRenderer.on('pedirEstado', () => paraPagina('pedirEstado'));
  ipcRenderer.on('pedirPokemons', () => paraPagina('pedirPokemons'));

  // Preenche o e-mail da conta na tela de login (a senha fica por sua conta).
  let emailConta = '';
  let observador = null;
  ipcRenderer.on('email', (_ev, email) => { emailConta = email || ''; preencherEmail(); });
  function preencherEmail() {
    const campo = document.getElementById('login-id');
    if (!campo || !emailConta) return;
    if (!campo.value) {
      campo.value = emailConta;
      campo.dispatchEvent(new Event('input', { bubbles: true }));
    }
    observador?.disconnect(); // preenche uma vez só; não briga com o que você digitar
  }
  window.addEventListener('DOMContentLoaded', () => {
    observador = new MutationObserver(preencherEmail);
    observador.observe(document.body, { childList: true, subtree: true });
    preencherEmail();
  });
}
