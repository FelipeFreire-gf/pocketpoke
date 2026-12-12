'use strict';

// Login com Google pelo navegador padrão do usuário.
// O Google não deixa entrar dentro de apps; então o login é feito no navegador e o favorito
// "Enviar para o PocketPoke" copia a sessão do jogo, que o app pega sozinho e aplica na conta.
// Usa as globais de renderer.js: el, $, cfg, contas, wcParaConta, mostrar, ativarAba, abrirModal, URL_JOGO.

const Importar = (() => {
  // Código do favorito (roda na página do jogo, no navegador do usuário).
  const CODIGO_FAVORITO = 'javascript:(function(){try{'
    + "if(!/(^|\\.)pokeidle\\.io$/.test(location.hostname)){alert('Abra o jogo em pokeidle.io e clique de novo no favorito.');return;}"
    + "var s=localStorage.getItem('sessao');var o=s&&JSON.parse(s);"
    + "if(!o||!o.token){alert('Entre no jogo primeiro (Login com Google) e depois clique no favorito.');return;}"
    + "var t=btoa(unescape(encodeURIComponent(JSON.stringify({sessao:s,dispositivo:localStorage.getItem('id-dispositivo')}))));"
    + "location.href='http://127.0.0.1:47831/pocketpoke/login?d='+encodeURIComponent(t);"
    + "}catch(e){alert('PocketPoke: '+e.message);}})();";

  let atual = null; // { contaId, modal, status, ... }

  function nomeDa(contaId) {
    return cfg.contas.find((c) => c.id === contaId)?.nome ?? contaId;
  }

  function definirStatus(tipo, texto) {
    if (!atual) return;
    atual.status.className = `imp-status ${tipo}`;
    atual.status.replaceChildren(tipo === 'esperando' ? el('span', { class: 'giro' }) : '', texto);
  }

  async function abrir(contaId, abrirNavegador) {
    if (atual) atual.modal.fechar();
    if (!contas.has(contaId)) return;
    mostrar(contaId);

    const favorito = el('a', { class: 'favorito', href: CODIGO_FAVORITO, draggable: 'true', title: 'Arraste para a barra de favoritos' },
      '⭐ Enviar para o PocketPoke');
    favorito.addEventListener('click', (e) => e.preventDefault());
    favorito.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/uri-list', CODIGO_FAVORITO);
      e.dataTransfer.setData('text/plain', CODIGO_FAVORITO);
      e.dataTransfer.setData('text/x-moz-url', `${CODIGO_FAVORITO}\nEnviar para o PocketPoke`);
    });
    const copiado = el('span', { class: 'msg ok' });
    const copiar = el('button', {
      class: 'btn', type: 'button',
      onclick: async () => {
        await window.pp.importar.copiar(CODIGO_FAVORITO);
        copiado.textContent = 'Código copiado!';
        setTimeout(() => { copiado.textContent = ''; }, 2500);
      },
    }, 'Copiar código do favorito');

    const status = el('div', { class: 'imp-status' });
    const corpo = el('div', { class: 'imp' },
      el('p', { class: 'sub' }, 'O Google não permite login dentro de apps. Você entra pelo seu navegador (Chrome, Firefox, Brave, Edge…) e envia o login para cá com um clique.'),
      el('div', { class: 'imp-passo' },
        el('b', {}, '1. Só na primeira vez: crie o favorito'),
        el('p', { class: 'sub pequeno' }, 'Arraste o botão abaixo para a barra de favoritos do navegador. Se não der para arrastar, copie o código, crie um favorito novo e cole no campo "Endereço" (URL).'),
        el('div', { class: 'acoes' }, favorito, copiar, copiado)),
      el('div', { class: 'imp-passo' },
        el('b', {}, '2. Entre no jogo pelo navegador'),
        el('p', { class: 'sub pequeno' }, 'Use "Login com Google" no pokeidle.io. Quando o jogo abrir, clique no favorito "Enviar para o PocketPoke": a aba vai mostrar "Login enviado!".'),
        el('div', { class: 'acoes' },
          el('button', {
            class: 'btn primario', type: 'button',
            onclick: () => {
              definirStatus('esperando', 'Esperando você clicar no favorito no navegador…');
              iniciar(contaId, true);
            },
          }, 'Abrir pokeidle.io no navegador'))),
      el('div', { class: 'imp-passo' },
        el('b', {}, `3. O PocketPoke aplica o login na ${nomeDa(contaId)} sozinho`),
        status,
        el('p', { class: 'sub pequeno' }, 'Não clique em "Sair" no jogo pelo navegador: isso pode desconectar a conta aqui também.')));

    const modal = abrirModal({ titulo: `Entrar com Google · ${nomeDa(contaId)}`, corpo, largura: 560 });
    // Ao fechar a janela (X, Esc ou clique fora), para de esperar.
    const fecharOriginal = modal.fechar;
    const ctx = { contaId, modal, status };
    modal.fechar = () => { if (atual === ctx) { atual = null; window.pp.importar.cancelar(); } fecharOriginal(); };
    new MutationObserver((_m, obs) => {
      if (!document.body.contains(status)) { obs.disconnect(); if (atual === ctx) { atual = null; window.pp.importar.cancelar(); } }
    }).observe(document.body, { childList: true });
    atual = ctx;

    definirStatus('esperando', 'Esperando você clicar no favorito no navegador…');
    await iniciar(contaId, abrirNavegador);
  }

  async function iniciar(contaId, abrirNavegador) {
    const r = await window.pp.importar.iniciar(contaId, abrirNavegador);
    if (r?.ok === false) definirStatus('erro', r.erro);
  }

  async function aplicar(contaId, { nick, sessao, dispositivo }) {
    const c = contas.get(contaId);
    const wv = c?.jogo?.wv;
    if (!wv) throw new Error('Conta não encontrada.');
    mostrar(contaId);
    ativarAba(contaId, c.jogo);
    if (!String(wv.getURL()).startsWith('https://pokeidle.io/')) {
      await wv.loadURL(URL_JOGO).catch(() => {});
    }
    await wv.executeJavaScript(
      `localStorage.setItem('sessao', ${JSON.stringify(sessao)});`
      + (dispositivo ? `localStorage.setItem('id-dispositivo', ${JSON.stringify(dispositivo)});` : '')
      + 'true',
    );
    await wv.loadURL(URL_JOGO).catch(() => {});
    return nick;
  }

  function montar() {
    window.pp.importar.aoPedido(({ wcId }) => {
      const contaId = wcParaConta.get(wcId);
      if (contaId) abrir(contaId, true);
    });
    window.pp.importar.aoRecebido(async (d) => {
      const ctx = atual && atual.contaId === d.contaId ? atual : null;
      if (ctx) definirStatus('esperando', `Login de ${d.nick} recebido. Entrando…`);
      try {
        await aplicar(d.contaId, d);
        if (ctx && atual === ctx) {
          definirStatus('ok', `Pronto! ${d.nick} entrou na ${nomeDa(d.contaId)}.`);
          atual = null;
          setTimeout(() => ctx.modal.fechar(), 2500);
        }
      } catch (e) {
        if (ctx) definirStatus('erro', `Não consegui aplicar o login: ${e.message}`);
      }
    });
    window.pp.importar.aoErro((d) => {
      if (atual?.contaId === d.contaId) definirStatus('erro', `${d.erro} Continuo esperando…`);
    });
    window.pp.importar.aoExpirou((d) => {
      if (atual?.contaId !== d.contaId) return;
      definirStatus('erro', 'O tempo de espera acabou (15 min). Clique em "Abrir pokeidle.io no navegador" para tentar de novo.');
    });
  }

  return { abrir, montar };
})();
