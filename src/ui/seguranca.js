'use strict';

// Login do app, tela de descanso e menu de configurações (engrenagem).
// Usa as globais de renderer.js: el, $, cfg, salvar, mostrar, abrirModal.

const Seguranca = (() => {
  const SPRITE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/';
  let usuario = null;
  let travado = true;

  // -------------------------------------------------------------------------
  // Utilidades de formulário
  // -------------------------------------------------------------------------
  function campo(rotulo, props = {}) {
    const input = el('input', { class: 'campo', ...props });
    return { input, no: el('label', { class: 'campo-rotulo' }, rotulo, input) };
  }

  function mensagem() {
    const p = el('p', { class: 'msg' });
    return {
      no: p,
      erro(t) { p.className = 'msg erro'; p.textContent = t; },
      ok(t) { p.className = 'msg ok'; p.textContent = t; },
      limpar() { p.className = 'msg'; p.textContent = ''; },
    };
  }

  // Executa uma ação do processo principal travando o botão enquanto espera.
  async function executar(botao, msg, acao) {
    msg.limpar();
    botao.disabled = true;
    const texto = botao.textContent;
    botao.textContent = 'Aguarde…';
    try {
      const r = await acao();
      if (r?.ok === false) { msg.erro(r.erro); return null; }
      return r;
    } catch (e) {
      msg.erro(e.message);
      return null;
    } finally {
      botao.disabled = false;
      botao.textContent = texto;
    }
  }

  // -------------------------------------------------------------------------
  // Tela de login / cadastro / recuperação
  // -------------------------------------------------------------------------
  function telaLogin(aoEntrar) {
    const tela = $('#tela-login');
    const cartao = $('.login-cartao', tela);
    const corpo = el('div');
    cartao.replaceChildren(
      el('img', { class: 'login-logo', src: 'icone.png', alt: '' }),
      el('div', { class: 'marca' }, 'Pocket', el('span', {}, 'Poke')),
      corpo,
    );

    const trocar = (...filhos) => { corpo.replaceChildren(...filhos); corpo.querySelector('input')?.focus(); };

    function formCadastro() {
      const u = campo('Usuário', { maxlength: '32', autocomplete: 'username' });
      const s1 = campo('Senha', { type: 'password', autocomplete: 'new-password' });
      const s2 = campo('Confirmar senha', { type: 'password', autocomplete: 'new-password' });
      const pc = campo('Palavra-chave de recuperação', { maxlength: '100', autocomplete: 'off' });
      const msg = mensagem();
      const botao = el('button', { class: 'btn primario largo', type: 'submit' }, 'Criar acesso e salvar arquivo de recuperação');
      const form = el('form', { class: 'login-form' },
        el('h2', {}, 'Primeiro acesso'),
        el('p', { class: 'sub' }, 'Crie o usuário e a senha que vão proteger o app.'),
        u.no, s1.no, s2.no, pc.no,
        el('div', { class: 'info' },
          el('b', {}, 'Como funciona a recuperação: '),
          'ao criar o acesso, você escolhe onde salvar um arquivo de recuperação (.ppkey). '
          + 'Se esquecer a senha, vai precisar desse arquivo e da palavra-chave para criar uma nova. '
          + 'Guarde os dois em lugares seguros (a palavra-chave não diferencia maiúsculas).'),
        msg.no, botao);
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (s1.input.value !== s2.input.value) { msg.erro('As senhas não conferem.'); return; }
        const r = await executar(botao, msg, () => window.pp.auth.cadastrar({
          usuario: u.input.value, senha: s1.input.value, palavraChave: pc.input.value,
        }));
        if (!r) return;
        usuario = u.input.value.trim();
        const entrar = el('button', { class: 'btn primario largo', type: 'button', onclick: () => concluir() }, 'Entrar no app');
        trocar(
          el('h2', {}, 'Tudo pronto!'),
          el('p', {}, 'Seu arquivo de recuperação foi salvo em:'),
          el('code', { class: 'caminho' }, r.arquivo),
          el('p', { class: 'sub' }, 'Guarde esse arquivo e a palavra-chave. Sem os dois não dá para redefinir a senha.'),
          entrar,
        );
        entrar.focus();
      });
      trocar(form);
    }

    function formEntrar(usuarioSalvo) {
      const u = campo('Usuário', { value: usuarioSalvo ?? '', autocomplete: 'username' });
      const s = campo('Senha', { type: 'password', autocomplete: 'current-password' });
      const msg = mensagem();
      const botao = el('button', { class: 'btn primario largo', type: 'submit' }, 'Entrar');
      const form = el('form', { class: 'login-form' },
        el('h2', {}, 'Entrar'),
        u.no, s.no, msg.no, botao,
        el('button', { class: 'link', type: 'button', onclick: () => formRecuperar(usuarioSalvo) }, 'Esqueci minha senha'));
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const r = await executar(botao, msg, () => window.pp.auth.entrar({ usuario: u.input.value, senha: s.input.value }));
        if (!r) { s.input.select(); return; }
        usuario = r.usuario;
        concluir();
      });
      trocar(form);
      if (usuarioSalvo) s.input.focus();
    }

    function formRecuperar(usuarioSalvo) {
      const pc = campo('Palavra-chave', { autocomplete: 'off' });
      const s1 = campo('Nova senha', { type: 'password', autocomplete: 'new-password' });
      const s2 = campo('Confirmar nova senha', { type: 'password', autocomplete: 'new-password' });
      const msg = mensagem();
      const botao = el('button', { class: 'btn primario largo', type: 'submit' }, 'Selecionar arquivo de recuperação e redefinir');
      const form = el('form', { class: 'login-form' },
        el('h2', {}, 'Redefinir senha'),
        el('p', { class: 'sub' }, 'Informe a palavra-chave e a nova senha. Depois selecione o arquivo de recuperação (.ppkey) salvo no cadastro.'),
        pc.no, s1.no, s2.no, msg.no, botao,
        el('button', { class: 'link', type: 'button', onclick: () => formEntrar(usuarioSalvo) }, 'Voltar'));
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        if (s1.input.value !== s2.input.value) { msg.erro('As senhas não conferem.'); return; }
        const r = await executar(botao, msg, () => window.pp.auth.recuperar({ palavraChave: pc.input.value, novaSenha: s1.input.value }));
        if (!r) return;
        usuario = r.usuario;
        concluir();
      });
      trocar(form);
    }

    function concluir() {
      travado = false;
      tela.hidden = true;
      $('#btn-engrenagem').hidden = false;
      aoEntrar();
    }

    tela.hidden = false;
    window.pp.auth.status().then((st) => {
      if (st?.cadastrado) { usuario = st.usuario; formEntrar(st.usuario); } else formCadastro();
    });
  }

  // -------------------------------------------------------------------------
  // Tela de descanso
  // -------------------------------------------------------------------------
  const descanso = { timerRelogio: null, timerSprites: null, timerVolta: null };

  function mostrarDescanso() {
    const tela = $('#descanso');
    if (!tela.hidden) return;
    travado = true;
    document.activeElement?.blur?.();
    fecharModais();
    tela.hidden = false;
    $('#descanso-usuario').textContent = usuario ? `Olá, ${usuario}` : '';
    voltarAoDescanso();

    const relogio = () => {
      const agora = new Date();
      $('#descanso-hora').textContent = agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      const data = agora.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
      $('#descanso-data').textContent = data.charAt(0).toUpperCase() + data.slice(1);
    };
    relogio();
    descanso.timerRelogio = setInterval(relogio, 1000);
    soltarSprite();
    descanso.timerSprites = setInterval(soltarSprite, 2500);
  }

  // Pokémon passeando pela tela (sprites da PokeAPI, Kanto a Johto).
  function soltarSprite() {
    const ceu = $('#descanso-ceu');
    if (ceu.childElementCount > 14) return;
    const id = 1 + Math.floor(Math.random() * 251);
    const shiny = Math.random() < 0.06;
    const img = el('img', { class: 'passeio', alt: '', src: `${SPRITE}${shiny ? 'shiny/' : ''}${id}.png` });
    const paraDireita = Math.random() < 0.5;
    const dur = 18 + Math.random() * 14;
    img.style.top = `${8 + Math.random() * 78}%`;
    img.style.animationDuration = `${dur}s`;
    img.style.animationName = paraDireita ? 'passeio-dir' : 'passeio-esq';
    if (paraDireita) img.classList.add('virado');
    img.addEventListener('animationend', () => img.remove());
    img.addEventListener('error', () => img.remove());
    ceu.append(img);
  }

  function voltarAoDescanso() {
    clearTimeout(descanso.timerVolta);
    $('#descanso-senha-caixa').hidden = true;
    $('#descanso-dica').hidden = false;
    $('#descanso-senha').value = '';
    $('#descanso-msg').textContent = '';
  }

  function pedirSenha() {
    $('#descanso-dica').hidden = true;
    $('#descanso-senha-caixa').hidden = false;
    $('#descanso-senha').focus();
    clearTimeout(descanso.timerVolta);
    descanso.timerVolta = setTimeout(voltarAoDescanso, 30_000);
  }

  function esconderDescanso() {
    clearInterval(descanso.timerRelogio);
    clearInterval(descanso.timerSprites);
    clearTimeout(descanso.timerVolta);
    $('#descanso-ceu').replaceChildren();
    $('#descanso').hidden = true;
    travado = false;
  }

  function montarDescanso() {
    const tela = $('#descanso');
    tela.addEventListener('click', (ev) => {
      if ($('#descanso-senha-caixa').hidden) pedirSenha();
      else if (!ev.target.closest('#descanso-senha-caixa')) voltarAoDescanso();
    });
    document.addEventListener('keydown', (ev) => {
      if (tela.hidden) return;
      if (ev.key === 'Escape') voltarAoDescanso();
      else if ($('#descanso-senha-caixa').hidden) pedirSenha();
      else { clearTimeout(descanso.timerVolta); descanso.timerVolta = setTimeout(voltarAoDescanso, 30_000); }
    });
    $('#descanso-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const botao = $('#descanso-form button');
      botao.disabled = true;
      const r = await window.pp.auth.desbloquear($('#descanso-senha').value).finally(() => { botao.disabled = false; });
      if (r?.ok) esconderDescanso();
      else {
        $('#descanso-msg').textContent = r?.erro ?? 'Senha incorreta.';
        $('#descanso-senha').select();
      }
    });
    window.pp.aoBloquear(mostrarDescanso);
  }

  // -------------------------------------------------------------------------
  // Configurações (engrenagem)
  // -------------------------------------------------------------------------
  function abrirConfiguracoes() {
    cfg.descanso ??= { ativo: true, minutos: 10, aoSuspender: true };
    const d = cfg.descanso;

    // Tela de descanso
    const ativo = el('input', { type: 'checkbox' });
    ativo.checked = !!d.ativo;
    const minutos = el('input', { class: 'campo curto', type: 'number', min: '1', max: '720', step: '1', value: String(d.minutos) });
    const aoSuspender = el('input', { type: 'checkbox' });
    aoSuspender.checked = !!d.aoSuspender;
    const salvo = el('span', { class: 'msg ok' });
    const aplicar = () => {
      d.ativo = ativo.checked;
      d.minutos = Math.min(720, Math.max(1, Math.floor(Number(minutos.value) || 10)));
      d.aoSuspender = aoSuspender.checked;
      minutos.disabled = !d.ativo;
      salvar();
      salvo.textContent = 'Salvo';
      setTimeout(() => { salvo.textContent = ''; }, 1500);
    };
    for (const c of [ativo, minutos, aoSuspender]) c.addEventListener('change', aplicar);
    minutos.disabled = !d.ativo;

    const secDescanso = el('section', { class: 'cfg-secao' },
      el('h3', {}, 'Tela de descanso'),
      el('label', { class: 'check' }, ativo, ' Ativar tela de descanso'),
      el('label', { class: 'linha-cfg' }, 'Entrar na tela de descanso após', minutos, 'minutos sem mexer no app'),
      el('label', { class: 'check' }, aoSuspender, ' Bloquear também quando o computador for bloqueado ou suspenso'),
      el('p', { class: 'sub pequeno' }, 'O jogo e as automações continuam rodando por trás. Para sair, clique na tela e digite a senha.'),
      el('div', { class: 'acoes' },
        el('button', { class: 'btn', type: 'button', onclick: () => { modal.fechar(); window.pp.bloquear(); } }, 'Bloquear agora'),
        salvo));

    // Alterar senha
    const atual = campo('Senha atual', { type: 'password', autocomplete: 'current-password' });
    const nova1 = campo('Nova senha', { type: 'password', autocomplete: 'new-password' });
    const nova2 = campo('Confirmar nova senha', { type: 'password', autocomplete: 'new-password' });
    const msgSenha = mensagem();
    const btSenha = el('button', { class: 'btn', type: 'submit' }, 'Alterar senha');
    const formSenha = el('form', { class: 'cfg-form' }, atual.no, nova1.no, nova2.no, msgSenha.no, btSenha);
    formSenha.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (nova1.input.value !== nova2.input.value) { msgSenha.erro('As senhas não conferem.'); return; }
      const r = await executar(btSenha, msgSenha, () => window.pp.auth.trocarSenha({ senhaAtual: atual.input.value, novaSenha: nova1.input.value }));
      if (r) { msgSenha.ok('Senha alterada.'); formSenha.reset(); }
    });

    // Novo arquivo de recuperação
    const atual2 = campo('Senha atual', { type: 'password', autocomplete: 'current-password' });
    const palavra = campo('Nova palavra-chave', { autocomplete: 'off' });
    const msgRec = mensagem();
    const btRec = el('button', { class: 'btn', type: 'submit' }, 'Gerar e salvar novo arquivo');
    const formRec = el('form', { class: 'cfg-form' },
      el('p', { class: 'sub pequeno' }, 'Use se perdeu o arquivo ou quer trocar a palavra-chave. O arquivo antigo deixa de funcionar.'),
      atual2.no, palavra.no, msgRec.no, btRec);
    formRec.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const r = await executar(btRec, msgRec, () => window.pp.auth.novoArquivo({ senhaAtual: atual2.input.value, palavraChave: palavra.input.value }));
      if (r) { msgRec.ok(`Novo arquivo salvo em: ${r.arquivo}`); formRec.reset(); }
    });

    const secSeguranca = el('section', { class: 'cfg-secao' },
      el('h3', {}, 'Segurança', el('small', { class: 'fraco' }, usuario ? ` · usuário ${usuario}` : '')),
      el('div', { class: 'cfg-colunas' },
        el('div', {}, el('h4', {}, 'Alterar senha'), formSenha),
        el('div', {}, el('h4', {}, 'Arquivo de recuperação'), formRec)));

    const secContas = el('section', { class: 'cfg-secao' },
      el('h3', {}, 'Contas'),
      el('p', { class: 'sub pequeno' }, 'Nome e e-mail de cada conta também podem ser editados pelo lápis ✎ no menu lateral.'),
      el('button', { class: 'btn', type: 'button', onclick: () => { modal.fechar(); mostrar('config'); } }, 'Editar nomes e e-mails'));

    const modal = abrirModal({ titulo: 'Configurações', corpo: el('div', {}, secDescanso, secSeguranca, secContas), largura: 720 });
  }

  function fecharModais() {
    for (const m of document.querySelectorAll('.modal-fundo')) m.remove();
  }

  return {
    iniciar(aoEntrar) {
      montarDescanso();
      $('#btn-engrenagem').addEventListener('click', abrirConfiguracoes);
      telaLogin(aoEntrar);
    },
    travado: () => travado,
  };
})();
