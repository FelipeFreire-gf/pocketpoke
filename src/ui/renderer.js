'use strict';

const URL_JOGO = 'https://pokeidle.io/app';
const REGRAS = [
  { chave: 'bola', titulo: 'Pokébolas', categoria: 'bola' },
  { chave: 'pocao', titulo: 'Poções', categoria: 'heal' },
  { chave: 'revive', titulo: 'Revives', categoria: 'revive' },
];

const $ = (sel, raiz = document) => raiz.querySelector(sel);
const el = (tag, props = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const f of filhos) if (f != null) e.append(f);
  return e;
};
const num = (n) => Number(n ?? 0).toLocaleString('pt-BR');

// Janela modal simples. Retorna { fechar }.
function abrirModal({ titulo, corpo, largura = 520 }) {
  const fechar = () => { fundo.remove(); document.removeEventListener('keydown', aoTecla); };
  const aoTecla = (e) => { if (e.key === 'Escape') fechar(); };
  const caixa = el('div', { class: 'modal', role: 'dialog', 'aria-label': titulo },
    el('div', { class: 'modal-topo' }, el('h2', {}, titulo),
      el('button', { class: 'btn-icone', type: 'button', title: 'Fechar', onclick: () => fechar() }, '✕')),
    el('div', { class: 'modal-corpo' }, corpo));
  caixa.style.width = `min(${largura}px, 94vw)`;
  const fundo = el('div', { class: 'modal-fundo' }, caixa);
  fundo.addEventListener('mousedown', (e) => { if (e.target === fundo) fechar(); });
  document.addEventListener('keydown', aoTecla);
  document.body.append(fundo);
  caixa.querySelector('input, select, textarea')?.focus();
  return { fechar };
}

let cfg = null;
const contas = new Map(); // id -> { painel, abas: [], abaAtiva, jogo, estado, itemMenu }
const wcParaConta = new Map(); // webContentsId -> contaId

// ---------------------------------------------------------------------------
// Navegação
// ---------------------------------------------------------------------------
function mostrar(painelId) {
  for (const p of document.querySelectorAll('.painel')) p.classList.toggle('ativo', p.id === `painel-${painelId}`);
  for (const b of document.querySelectorAll('.item-menu')) b.classList.toggle('ativo', b.dataset.painel === painelId);
  if (painelId === 'automacao') pintarAutomacao();
  if (painelId === 'precificador') Precificador.carregar();
  cfg.ultimaAba = painelId;
  salvar();
}

let timerSalvar = null;
function salvar() {
  clearTimeout(timerSalvar);
  timerSalvar = setTimeout(() => window.pp.salvarConfig(cfg), 300);
}

// ---------------------------------------------------------------------------
// Contas: painel com abas (jogo + páginas extras, ex.: votação)
// ---------------------------------------------------------------------------
function criarWebview(contaId, src, ehJogo) {
  const wv = el('webview', {
    partition: `persist:${contaId}`,
    src,
    allowpopups: '',
    webpreferences: 'backgroundThrottling=no',
  });
  wv.addEventListener('did-attach', () => {
    try { wcParaConta.set(wv.getWebContentsId(), contaId); } catch {}
  });
  if (ehJogo) {
    wv.addEventListener('dom-ready', () => {
      wcParaConta.set(wv.getWebContentsId(), contaId);
      enviarParaJogo(contaId);
    });
    wv.addEventListener('ipc-message', (ev) => {
      if (ev.channel !== 'jogo') return;
      const [tipo, dados] = ev.args;
      aoMsgDoJogo(contaId, tipo, dados);
    });
  } else {
    wv.addEventListener('dom-ready', () => wcParaConta.set(wv.getWebContentsId(), contaId));
  }
  return wv;
}

function enviarParaJogo(contaId) {
  const c = contas.get(contaId);
  const wv = c?.jogo?.wv;
  if (!wv) return;
  try {
    wv.send('regras', cfg.automacao[contaId]);
    wv.send('email', cfg.contas.find((x) => x.id === contaId)?.email ?? '');
  } catch { /* webview ainda não pronta; o dom-ready reenvia */ }
}

function montarConta(conta) {
  const barra = el('div', { class: 'barra-abas' });
  const area = el('div', { class: 'area-web' });
  const painel = el('section', { class: 'painel', id: `painel-${conta.id}` }, barra, area);
  $('#conteudo').prepend(painel);

  const abasEl = el('div', { class: 'abas' });
  const url = el('input', { class: 'url', placeholder: 'Abrir página (ex.: site de votação)…' });
  const abrirUrl = () => {
    let v = url.value.trim();
    if (!v) return;
    if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
    abrirPagina(conta.id, v);
    url.value = '';
  };
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') abrirUrl(); });

  barra.append(
    abasEl,
    el('span', { class: 'espaco' }),
    el('button', {
      class: 'btn btn-google', title: 'Entrar nesta conta com Google pelo navegador',
      onclick: () => Importar.abrir(conta.id, false),
    }, el('b', {}, 'G'), ' Login Google'),
    el('button', { class: 'btn-icone', title: 'Voltar', onclick: () => abaAtual(conta.id)?.wv.goBack() }, '←'),
    el('button', { class: 'btn-icone', title: 'Recarregar aba', onclick: () => abaAtual(conta.id)?.wv.reload() }, '⟳'),
    url,
    el('button', { class: 'btn', onclick: abrirUrl }, 'Abrir'),
    el('button', {
      class: 'btn-icone', title: 'Abrir aba atual no navegador do sistema',
      onclick: () => { const a = abaAtual(conta.id); if (a) window.pp.abrirExterno(a.wv.getURL()); },
    }, '↗'),
  );

  const c = { conta, painel, abasEl, area, abas: [], abaAtiva: null, jogo: null, estado: null, itemMenu: null };
  contas.set(conta.id, c);

  const wv = criarWebview(conta.id, URL_JOGO, true);
  c.jogo = adicionarAba(conta.id, wv, '🎮 Jogo', false);
}

function adicionarAba(contaId, wv, titulo, fechavel) {
  const c = contas.get(contaId);
  const rotulo = el('span', {}, titulo);
  const botao = el('button', { class: 'aba', title: titulo }, rotulo);
  const aba = { wv, botao, rotulo };
  if (fechavel) {
    botao.append(el('span', {
      class: 'fechar', title: 'Fechar',
      onclick: (e) => { e.stopPropagation(); fecharAba(contaId, aba); },
    }, '✕'));
    wv.addEventListener('page-title-updated', (e) => { rotulo.textContent = e.title; botao.title = e.title; });
  }
  botao.addEventListener('click', () => ativarAba(contaId, aba));
  c.abasEl.append(botao);
  c.area.append(wv);
  c.abas.push(aba);
  ativarAba(contaId, aba);
  return aba;
}

function ativarAba(contaId, aba) {
  const c = contas.get(contaId);
  c.abaAtiva = aba;
  for (const a of c.abas) {
    a.botao.classList.toggle('ativa', a === aba);
    a.wv.classList.toggle('ativa', a === aba);
  }
}

function fecharAba(contaId, aba) {
  const c = contas.get(contaId);
  c.abas = c.abas.filter((a) => a !== aba);
  aba.botao.remove();
  aba.wv.remove();
  if (c.abaAtiva === aba) ativarAba(contaId, c.jogo);
}

const abaAtual = (contaId) => contas.get(contaId)?.abaAtiva;

function abrirPagina(contaId, url) {
  const wv = criarWebview(contaId, url, false);
  adicionarAba(contaId, wv, 'Carregando…', true);
  mostrar(contaId);
}

// Páginas que o jogo tenta abrir em nova janela (ex.: botão de votar) viram abas da mesma conta.
window.pp.aoAbrirPagina(({ wcId, url }) => {
  const contaId = wcParaConta.get(wcId);
  if (contaId) abrirPagina(contaId, url);
  else window.pp.abrirExterno(url);
});

// ---------------------------------------------------------------------------
// Menu lateral
// ---------------------------------------------------------------------------
function pintarMenuContas() {
  const nav = $('#lista-contas');
  nav.replaceChildren();
  cfg.contas.forEach((conta, i) => {
    const c = contas.get(conta.id);
    const ponto = el('span', { class: 'ponto' });
    const nome = el('span', {}, conta.nome || `Conta ${i + 1}`);
    const sub = el('small', {}, conta.email || '✎ cadastrar e-mail e nome');
    const selo = el('span', { class: 'selo-auto', title: 'Automação ligada' }, 'AUTO');
    const lapis = el('span', {
      class: 'lapis', role: 'button', tabindex: '0', title: 'Editar nome e e-mail',
      onclick: (e) => { e.stopPropagation(); editarConta(conta.id); },
      onkeydown: (e) => { if (e.key === 'Enter') { e.stopPropagation(); editarConta(conta.id); } },
    }, '✎');
    const botao = el('button', {
      class: 'item-menu', dataset: { painel: conta.id }, title: conta.email || '',
      onclick: () => mostrar(conta.id),
    }, el('span', { class: 'ic' }, ponto), el('span', { class: 'txt' }, nome, sub), selo, lapis);
    nav.append(botao);
    c.itemMenu = { botao, ponto, sub, selo };
    atualizarMenuConta(conta.id);
  });
  for (const b of document.querySelectorAll('.item-menu')) {
    b.classList.toggle('ativo', b.dataset.painel === cfg.ultimaAba);
  }
}

function atualizarMenuConta(contaId) {
  const c = contas.get(contaId);
  if (!c?.itemMenu) return;
  const conta = cfg.contas.find((x) => x.id === contaId);
  const e = c.estado;
  c.itemMenu.ponto.classList.toggle('on', !!e?.conectado);
  const partes = [];
  if (e?.nick) partes.push(e.nick);
  if (e) partes.push(`${num(e.gold)} coins`);
  c.itemMenu.sub.textContent = partes.length ? partes.join(' · ') : (conta.email || '✎ cadastrar e-mail e nome');
  const auto = Object.values(cfg.automacao[contaId] ?? {}).some((r) => r.ativo);
  c.itemMenu.selo.style.display = auto ? '' : 'none';
}

// Cadastro/edição de uma conta: e-mail e o nome que aparece no menu.
function editarConta(contaId) {
  const conta = cfg.contas.find((x) => x.id === contaId);
  const i = cfg.contas.indexOf(conta);
  const email = el('input', { class: 'campo', type: 'email', value: conta.email, placeholder: 'email@gmail.com', autocomplete: 'off' });
  const nome = el('input', { class: 'campo', value: /^Conta \d$/.test(conta.nome) ? '' : conta.nome, placeholder: `Conta ${i + 1}`, maxlength: '30' });
  const form = el('form', { class: 'cfg-form' },
    el('label', { class: 'campo-rotulo' }, 'E-mail da conta no PokeIdle', email),
    el('label', { class: 'campo-rotulo' }, 'Nome da conta (aparece no menu)', nome),
    el('p', { class: 'sub pequeno' }, 'O e-mail é preenchido na tela de login do jogo desta conta.'),
    el('div', { class: 'acoes' }, el('button', { class: 'btn primario', type: 'submit' }, 'Salvar')));
  // Sugere o começo do e-mail como nome, se o nome ainda for o padrão.
  email.addEventListener('input', () => {
    if (!nome.value) nome.placeholder = email.value.split('@')[0] || `Conta ${i + 1}`;
  });
  nome.addEventListener('input', () => { nome.dataset.mexeu = '1'; });
  const modal = abrirModal({ titulo: `Conta ${i + 1}`, corpo: form, largura: 440 });
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    conta.email = email.value.trim();
    conta.nome = nome.value.trim() || (nome.placeholder !== `Conta ${i + 1}` ? nome.placeholder : '') || `Conta ${i + 1}`;
    aplicarContas();
    modal.fechar();
  });
}

// Reflete mudanças de nome/e-mail em todas as telas.
function aplicarContas() {
  salvar();
  pintarMenuContas();
  pintarConfig();
  for (const conta of cfg.contas) { enviarParaJogo(conta.id); atualizarCartao(conta.id); }
  Precificador.atualizarContas();
}

// ---------------------------------------------------------------------------
// Mensagens vindas do jogo
// ---------------------------------------------------------------------------
function aoMsgDoJogo(contaId, tipo, dados) {
  const c = contas.get(contaId);
  console.debug(`jogo ${contaId} ${tipo}`, JSON.stringify(dados).slice(0, 300));
  if (tipo === 'estado') {
    c.estado = dados;
    atualizarMenuConta(contaId);
    if ($('#painel-automacao').classList.contains('ativo')) atualizarCartao(contaId);
  } else if (tipo === 'pokemons') {
    Precificador.aoPokemons(contaId, dados);
  } else if (tipo === 'log') {
    registrar(contaId, dados.nivel, dados.msg);
  }
}

function registrar(contaId, nivel, msg) {
  const conta = cfg.contas.find((x) => x.id === contaId);
  const hora = new Date().toLocaleTimeString('pt-BR');
  const li = el('li', { class: nivel }, `[${hora}] ${conta?.nome ?? contaId}: ${msg}`);
  const log = $('#log');
  log.prepend(li);
  while (log.children.length > 300) log.lastChild.remove();
}

// ---------------------------------------------------------------------------
// Painel de automação
// ---------------------------------------------------------------------------
const cartoes = new Map(); // contaId -> { info, regras: { chave: {...elementos} } }

function opcoesDe(contaId, regra) {
  const e = contas.get(contaId)?.estado;
  if (!e) return [];
  return regra.categoria === 'bola' ? e.bolas : e.itens.filter((i) => i.categoria === regra.categoria);
}

function pintarAutomacao() {
  const host = $('#cartoes-automacao');
  if (!cartoes.size) {
    for (const conta of cfg.contas) {
      const info = el('span', { class: 'info' });
      const titulo = el('b');
      const regrasEl = {};
      const cartao = el('div', { class: 'cartao' }, el('div', { class: 'cartao-topo' }, titulo, info));
      for (const regra of REGRAS) {
        const frag = $('#tpl-regra').content.cloneNode(true);
        const linha = frag.firstElementChild;
        const r = {
          linha,
          ativo: $('.r-ativo', linha), id: $('.r-id', linha), qtd: $('.r-qtd', linha),
          limite: $('.r-limite', linha), tem: $('.r-tem', linha),
        };
        $('.r-titulo', linha).textContent = regra.titulo;
        const alterar = () => {
          const alvo = cfg.automacao[conta.id][regra.chave];
          alvo.ativo = r.ativo.checked;
          alvo.id = r.id.value === '' ? null : r.id.value;
          alvo.qtd = Math.max(1, Math.min(9999, Math.floor(Number(r.qtd.value) || 1)));
          alvo.limite = Math.max(0, Math.floor(Number(r.limite.value) || 0));
          if (alvo.ativo && alvo.id == null) {
            registrar(conta.id, 'aviso', `${regra.titulo}: escolha qual item comprar.`);
          }
          salvar();
          enviarParaJogo(conta.id);
          atualizarMenuConta(conta.id);
          atualizarCartao(conta.id);
        };
        for (const campo of [r.ativo, r.id, r.qtd, r.limite]) campo.addEventListener('change', alterar);
        regrasEl[regra.chave] = r;
        cartao.append(linha);
      }
      host.append(cartao);
      cartoes.set(conta.id, { titulo, info, regras: regrasEl });
    }
  }
  for (const conta of cfg.contas) atualizarCartao(conta.id, true);
}

function atualizarCartao(contaId, completo = false) {
  const k = cartoes.get(contaId);
  if (!k) return;
  const conta = cfg.contas.find((x) => x.id === contaId);
  const e = contas.get(contaId)?.estado;
  k.titulo.textContent = conta.nome;
  k.info.textContent = e
    ? `${e.nick ?? '—'} · ${num(e.gold)} coins · ${e.conectado ? 'conectado' : 'desconectado'}`
    : 'abra a conta e faça login para carregar os itens';

  for (const regra of REGRAS) {
    const r = k.regras[regra.chave];
    const salvo = cfg.automacao[contaId][regra.chave];
    const opcoes = opcoesDe(contaId, regra);

    // Recria o <select> só se a lista mudou (para não fechar o menu enquanto você escolhe).
    const assinatura = opcoes.map((o) => `${o.id}:${o.preco}`).join(',');
    if (completo || r.id.dataset.assinatura !== assinatura) {
      r.id.dataset.assinatura = assinatura;
      r.id.replaceChildren(el('option', { value: '' }, '— escolha —'));
      for (const o of opcoes) r.id.append(el('option', { value: String(o.id) }, `${o.nome} (${num(o.preco)} coins)`));
      if (salvo.id != null && !opcoes.some((o) => String(o.id) === String(salvo.id))) {
        r.id.append(el('option', { value: String(salvo.id) }, `Item #${salvo.id} (salvo)`));
      }
    }
    if (document.activeElement !== r.id) r.id.value = salvo.id == null ? '' : String(salvo.id);
    if (completo || document.activeElement !== r.qtd) r.qtd.value = salvo.qtd;
    if (completo || document.activeElement !== r.limite) r.limite.value = salvo.limite;
    r.ativo.checked = !!salvo.ativo;

    const atual = opcoes.find((o) => String(o.id) === String(salvo.id));
    r.tem.textContent = atual ? `tem: ${num(atual.tem)}` : '';
    r.tem.classList.toggle('baixo', !!atual && atual.tem <= salvo.limite);
  }
}

// ---------------------------------------------------------------------------
// Configuração das contas
// ---------------------------------------------------------------------------
function pintarConfig() {
  const form = $('#form-contas');
  form.replaceChildren();
  const campos = cfg.contas.map((conta, i) => {
    const nome = el('input', { value: conta.nome, placeholder: `Conta ${i + 1}`, maxlength: '30' });
    const email = el('input', { type: 'email', value: conta.email, placeholder: 'email@gmail.com' });
    form.append(el('div', { class: 'linha-conta' }, el('b', {}, `#${i + 1}`), nome, email));
    return { conta, nome, email };
  });
  const ok = el('span', { class: 'salvo' });
  form.append(el('div', { class: 'acoes' }, el('button', { class: 'btn primario', type: 'submit' }, 'Salvar'), ok));
  form.onsubmit = (ev) => {
    ev.preventDefault();
    for (const { conta, nome, email } of campos) {
      conta.nome = nome.value.trim() || conta.nome;
      conta.email = email.value.trim();
    }
    aplicarContas();
    ok.textContent = 'Salvo!';
    setTimeout(() => { ok.textContent = ''; }, 2000);
  };
}

// ---------------------------------------------------------------------------
// Painel Hunt
// ---------------------------------------------------------------------------
function montarHunt() {
  const wv = $('#wv-hunt');
  wv.classList.add('ativa');
  for (const aba of document.querySelectorAll('#painel-hunt .aba')) {
    aba.addEventListener('click', () => {
      for (const a of document.querySelectorAll('#painel-hunt .aba')) a.classList.toggle('ativa', a === aba);
      wv.loadURL(aba.dataset.guia);
    });
  }
  $('#hunt-recarregar').onclick = () => wv.reload();
  $('#hunt-externo').onclick = () => window.pp.abrirExterno(wv.getURL());
}

// ---------------------------------------------------------------------------
// Versão no rodapé e aviso de atualização baixada.
async function montarAtualizacao() {
  const versao = await window.pp.versao();
  $('#rodape-versao').textContent = `v${versao}`;
  window.pp.aoAtualizacaoPronta(({ versao: nova }) => {
    const aviso = $('#aviso-atualizacao');
    aviso.replaceChildren(
      el('span', {}, `Nova versão ${nova} pronta`),
      el('button', { class: 'btn primario', type: 'button', onclick: () => window.pp.instalarAtualizacao() }, 'Reiniciar e atualizar'));
    aviso.hidden = false;
  });
}

async function iniciarApp() {
  cfg = await window.pp.lerConfig();
  for (const conta of [...cfg.contas].reverse()) montarConta(conta);
  pintarMenuContas();
  pintarConfig();
  montarHunt();
  for (const b of document.querySelectorAll('#lateral nav:not(#lista-contas) .item-menu')) {
    b.addEventListener('click', () => mostrar(b.dataset.painel));
  }
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && /^[1-4]$/.test(e.key) && !Seguranca.travado()) mostrar(cfg.contas[Number(e.key) - 1].id);
  });
  window.pp.aoAtalhoConta((n) => mostrar(cfg.contas[n - 1].id));
  Precificador.montar();
  Importar.montar();
  montarAtualizacao();
  const valido = ['hunt', 'precificador', 'automacao', 'config', ...cfg.contas.map((c) => c.id)];
  mostrar(valido.includes(cfg.ultimaAba) ? cfg.ultimaAba : cfg.contas[0].id);
}

