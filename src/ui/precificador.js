'use strict';

// Precificador de Pokémon: estima o preço em Gemas a partir de vendas recentes do mercado.
// Usa as globais de renderer.js: el, $, num, contas, cfg.

const Precificador = (() => {
  const SPRITE = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/';
  const DIA_MIN = 60 * 24;

  let V = null;               // vendas decodificadas
  let especiesNome = new Map(); // speciesId -> nome (catálogo do jogo)
  let dexPorNome = new Map();   // nome minúsculo -> nº da Pokédex (1..1025)
  let carregando = null;
  const pokemonsDaConta = new Map(); // contaId -> lista
  let alvo = null;            // { speciesId, nome, level, nota, shiny, mega, zmove, aoe }

  // -------------------------------------------------------------------------
  // Dados
  // -------------------------------------------------------------------------
  function decodificar(d) {
    const v = d.vendas;
    const c = v.campos;
    const n = v.n;
    const at = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i++) { acc += c.at[i]; at[i] = acc; } // minutos desde 1970, acumulados
    const porEspecie = new Map();
    const porFamilia = new Map();
    const nomePorEspecie = new Map();
    const familiaDe = new Map();
    for (let i = 0; i < n; i++) {
      const sp = c.speciesId[i];
      if (!porEspecie.has(sp)) porEspecie.set(sp, []);
      porEspecie.get(sp).push(i);
      const fam = c.family[i];
      if (!porFamilia.has(fam)) porFamilia.set(fam, []);
      porFamilia.get(fam).push(i);
      if (!nomePorEspecie.has(sp)) nomePorEspecie.set(sp, v.nomes[c.name[i]]);
      familiaDe.set(sp, fam);
    }
    return {
      n, c, at, nomes: v.nomes, porEspecie, porFamilia, nomePorEspecie, familiaDe,
      agora: acc, geradoEm: d.geradoEm, janelaDias: d.janelaDias,
      basePlana: new Map(), premios: null,
    };
  }

  async function carregar(forcar = false) {
    if (carregando && !forcar) return carregando;
    carregando = (async () => {
      status('Carregando vendas do mercado…');
      const [vendas, especies] = await Promise.all([
        window.pp.vendas(forcar),
        window.pp.especies().catch(() => []),
      ]);
      V = decodificar(vendas);
      especiesNome = new Map(especies);
      for (const [id, nome] of V.nomePorEspecie) if (!especiesNome.has(id)) especiesNome.set(id, nome);
      dexPorNome = new Map();
      for (const [id, nome] of especiesNome) if (id >= 1 && id <= 1025) dexPorNome.set(nome.toLowerCase(), id);
      if (ui.lista) preencherListaEspecies();
      status(`${num(V.n)} vendas dos últimos ${V.janelaDias} dias · dados de ${new Date(V.geradoEm).toLocaleString('pt-BR')}`);
      calcular();
    })();
    carregando.catch((e) => { carregando = null; status(`Não consegui carregar as vendas: ${e.message}`, true); });
    return carregando;
  }

  // -------------------------------------------------------------------------
  // Sprites (PokeAPI)
  // -------------------------------------------------------------------------
  const cacheDex = new Map();
  function dexDe(speciesId, nome) {
    if (speciesId >= 1 && speciesId <= 1025) return speciesId;
    const chave = `${speciesId}|${nome}`;
    if (cacheDex.has(chave)) return cacheDex.get(chave);
    // Formas especiais ("Mega Charizard Y", "Furious Gyarados"): usa a espécie base contida no nome.
    let dex = null;
    let melhor = 0;
    const baixo = ` ${String(nome ?? '').toLowerCase()} `;
    for (const [n, id] of dexPorNome) {
      if (n.length > melhor && baixo.includes(` ${n} `)) { melhor = n.length; dex = id; }
    }
    if (!dex && speciesId >= 3000 && speciesId < 4000) dex = speciesId - 3000;
    cacheDex.set(chave, dex);
    return dex;
  }

  function sprite(speciesId, nome, shiny, tam = 48) {
    const dex = dexDe(speciesId, nome);
    const img = el('img', { class: 'sprite', width: String(tam), height: String(tam), alt: '', loading: 'lazy' });
    if (!dex) { img.classList.add('vazio'); return img; }
    img.src = `${SPRITE}${shiny ? 'shiny/' : ''}${dex}.png`;
    img.addEventListener('error', () => {
      if (shiny && !img.dataset.semShiny) { img.dataset.semShiny = '1'; img.src = `${SPRITE}${dex}.png`; } else img.classList.add('vazio');
    }, { once: false });
    return img;
  }

  // -------------------------------------------------------------------------
  // Estatística
  // -------------------------------------------------------------------------
  function quantis(itens, qs) { // itens: [{ v, w }]
    const ord = itens.filter((x) => x.w > 0).sort((a, b) => a.v - b.v);
    const total = ord.reduce((s, x) => s + x.w, 0);
    return qs.map((q) => {
      if (!ord.length) return null;
      let acc = 0;
      for (const x of ord) { acc += x.w; if (acc >= q * total) return x.v; }
      return ord.at(-1).v;
    });
  }
  const nEfetivo = (itens) => {
    const s = itens.reduce((a, x) => a + x.w, 0);
    const s2 = itens.reduce((a, x) => a + x.w * x.w, 0);
    return s2 > 0 ? (s * s) / s2 : 0;
  };
  const mediana = (arr) => {
    if (!arr.length) return null;
    const o = [...arr].sort((a, b) => a - b);
    const m = o.length >> 1;
    return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
  };

  // Quão parecida uma venda é com o Pokémon avaliado.
  function peso(i, a) {
    const { c, at, agora } = V;
    const nota = c.nota[i];
    const wNota = a.nota != null && nota != null ? Math.exp(-0.5 * ((nota - a.nota) / 0.35) ** 2) : 0.6;
    const dn = Math.log((c.level[i] + 1) / (a.level + 1));
    const wNivel = Math.exp(-0.5 * (dn / 0.45) ** 2);
    const wTempo = 0.5 ** ((agora - at[i]) / (10 * DIA_MIN));
    const wIncerta = c.uncertain[i] ? 0.5 : 1;
    return wNota * wNivel * wTempo * wIncerta;
  }

  const mesmoTipo = (i, a) => !!V.c.shiny[i] === !!a.shiny && !!V.c.mega[i] === !!a.mega;
  const semAdicionais = (i) => !V.c.zmove[i] && !V.c.aoe[i];

  // Mediana simples das vendas sem adicionais de uma espécie (para medir o valor dos adicionais).
  function basePlana(sp, shiny, mega) {
    const k = `${sp}|${+shiny}|${+mega}`;
    if (V.basePlana.has(k)) return V.basePlana.get(k);
    const precos = (V.porEspecie.get(sp) ?? [])
      .filter((i) => !!V.c.shiny[i] === shiny && !!V.c.mega[i] === mega && semAdicionais(i))
      .map((i) => V.c.price[i]);
    const r = precos.length >= 3 ? mediana(precos) : null;
    V.basePlana.set(k, r);
    return r;
  }

  // Quanto o Z-Move / AoE somam ao preço: diferença entre a venda com o adicional e a
  // mediana da mesma espécie sem adicionais. Vendas recentes pesam mais (meia-vida de 7 dias).
  function premios() {
    if (V.premios) return V.premios;
    const { c, at, agora, n } = V;
    const grupos = {};
    for (let i = 0; i < n; i++) {
      if (!c.zmove[i] && !c.aoe[i]) continue;
      if (c.uncertain[i]) continue;
      const base = basePlana(c.speciesId[i], !!c.shiny[i], !!c.mega[i]);
      if (base == null) continue;
      const tipo = tipoAdicional(!!c.zmove[i], !!c.aoe[i]);
      const item = { v: c.price[i] - base, w: 0.5 ** ((agora - at[i]) / (7 * DIA_MIN)) };
      for (const g of [`${tipo}|${c.shiny[i] ? 's' : 'n'}`, `${tipo}|*`]) (grupos[g] ??= []).push(item);
    }
    const r = {};
    for (const [k, itens] of Object.entries(grupos)) {
      const [q25, q50, q75] = quantis(itens, [0.25, 0.5, 0.75]).map((x) => Math.max(0, x));
      r[k] = { valor: q50, q25, q75, n: itens.length };
    }
    V.premios = r;
    return r;
  }

  const tipoAdicional = (z, a) => (z && a ? 'ambos' : z ? 'zmove' : a ? 'aoe' : null);
  const ROTULO_AD = { ambos: 'Z-Move + AoE', zmove: 'Z-Move', aoe: 'AoE' };

  function premioDe(tipo, shiny) {
    const p = premios();
    const especifico = p[`${tipo}|${shiny ? 's' : 'n'}`];
    if (especifico?.n >= 8) return especifico;
    const geral = p[`${tipo}|*`];
    return geral?.n >= 5 ? geral : null;
  }

  // Valor dos adicionais (com faixa). "Ambos" usa vendas com os dois; se forem poucas, soma os separados.
  function premioTotal(tipo, shiny) {
    if (!tipo) return { valor: 0, q25: 0, q75: 0, partes: [] };
    const p = premioDe(tipo, shiny);
    if (p) return { ...p, partes: [{ rotulo: ROTULO_AD[tipo], valor: p.valor, n: p.n }] };
    if (tipo !== 'ambos') return null;
    const z = premioDe('zmove', shiny);
    const a = premioDe('aoe', shiny);
    if (!z || !a) return null;
    return {
      valor: z.valor + a.valor, q25: z.q25 + a.q25, q75: z.q75 + a.q75,
      partes: [{ rotulo: 'Z-Move', valor: z.valor, n: z.n }, { rotulo: 'AoE', valor: a.valor, n: a.n }],
    };
  }

  function avaliar(a) {
    const c = V.c;
    const daEspecie = V.porEspecie.get(a.speciesId) ?? [];
    const coletar = (lista, filtro, fator = 1) => lista.filter(filtro).map((i) => ({ i, v: c.price[i], w: peso(i, a) * fator }));

    // 1) Base: mesma espécie, shiny e mega, sem adicionais.
    let base = coletar(daEspecie, (i) => mesmoTipo(i, a) && semAdicionais(i));
    let usouFamilia = false;
    let usouDescontados = false;
    // Pouca venda sem adicionais: usa vendas da espécie COM adicionais, descontando o valor deles.
    if (nEfetivo(base) < 4) {
      for (const i of daEspecie) {
        if (!mesmoTipo(i, a) || semAdicionais(i)) continue;
        const p = premioTotal(tipoAdicional(!!c.zmove[i], !!c.aoe[i]), !!c.shiny[i]);
        if (!p) continue;
        const v = c.price[i] - p.valor;
        if (v > 0) { base.push({ i, v, w: peso(i, a) * 0.7 }); usouDescontados = true; }
      }
    }
    // Ainda pouco: completa com o resto da família (peso menor).
    if (nEfetivo(base) < 4) {
      const fam = V.familiaDe.get(a.speciesId);
      const daFamilia = (V.porFamilia.get(fam) ?? []).filter((i) => c.speciesId[i] !== a.speciesId);
      const extra = coletar(daFamilia, (i) => mesmoTipo(i, a) && semAdicionais(i), 0.5);
      if (extra.length) { base = base.concat(extra); usouFamilia = true; }
    }
    const [b25, b50, b75] = quantis(base, [0.25, 0.5, 0.75]);

    // 2) Adicionais do Pokémon avaliado.
    const tipoAd = tipoAdicional(a.zmove, a.aoe);
    const premio = premioTotal(tipoAd, a.shiny);

    // 3) Vendas com exatamente a mesma configuração (espécie + adicionais).
    const identicas = tipoAd
      ? coletar(daEspecie, (i) => mesmoTipo(i, a) && !!c.zmove[i] === !!a.zmove && !!c.aoe[i] === !!a.aoe)
      : base.filter((x) => c.speciesId[x.i] === a.speciesId && semAdicionais(x.i));
    const nIdent = nEfetivo(identicas);
    const [i25, i50, i75] = quantis(identicas, [0.25, 0.5, 0.75]);

    let metodo;
    let faixa;
    let nUsado;
    let amostra;
    if (tipoAd && (nIdent >= 5 || ((b50 == null || !premio) && identicas.length))) {
      metodo = 'identicas';
      faixa = [i25, i50, i75];
      nUsado = nIdent;
      amostra = identicas;
    } else if (b50 != null && (premio || !tipoAd)) {
      metodo = tipoAd ? 'base+adicionais' : 'base';
      faixa = [b25 + premio.q25, b50 + premio.valor, b75 + premio.q75];
      nUsado = nEfetivo(base);
      amostra = tipoAd ? identicas.concat(base) : base;
    } else if (b50 != null) {
      metodo = 'base-sem-premio';
      faixa = [b25, b50, b75];
      nUsado = nEfetivo(base);
      amostra = base;
    } else {
      return { vazio: true };
    }

    const aproximado = usouFamilia || usouDescontados;
    const confianca = nUsado >= 12 && !aproximado ? 'Alta' : nUsado >= 5 ? 'Média' : 'Baixa';
    const topo = [...new Map(amostra.map((x) => [x.i, x])).values()].sort((x, y) => y.w - x.w).slice(0, 15);
    return {
      metodo, faixa, confianca, nUsado, usouFamilia, usouDescontados, nTotal: amostra.length,
      base: b50 != null ? { faixa: [b25, b50, b75], n: nEfetivo(base) } : null,
      premio: premio?.valor ?? 0,
      detalhePremio: premio?.partes ?? [],
      identicas: identicas.length ? { mediana: i50, n: nIdent } : null,
      topo,
    };
  }

  // -------------------------------------------------------------------------
  // Ficha colada ("Copiar p/ ChatGPT" do jogo, em pt/en/es)
  // -------------------------------------------------------------------------
  function lerFicha(texto) {
    const linhas = String(texto ?? '').split(/\r?\n/);
    const campo = (re) => {
      for (const l of linhas) {
        const m = l.match(new RegExp(`^\\s*[-*]?\\s*(?:${re})\\s*:\\s*(.+)$`, 'i'));
        if (m) return m[1].trim();
      }
      return null;
    };
    const inteiro = (s) => { const m = String(s ?? '').match(/\d[\d.,]*/); return m ? Number(m[0].replace(/[.,]/g, '')) : null; };
    const decimal = (s) => { const m = String(s ?? '').match(/\d+(?:[.,]\d+)?/); return m ? Number(m[0].replace(',', '.')) : null; };
    const sim = (s) => /^(sim|yes|s[ií])\b/i.test(s ?? '');

    const esp = campo('esp[ée]cie|species|especie');
    if (!esp) return null;
    const nome = esp.replace(/\s*\(#\d+\).*$/, '').replace(/\s+[—–]\s+.*$/, '').replace(/✨/g, '').trim();
    const zm = campo('z-move');
    const aoe = campo('tm aoe|aoe tm');
    return {
      nome,
      dex: inteiro(esp.match(/\(#(\d+)\)/)?.[1]),
      shiny: sim(campo('shiny')),
      level: inteiro(campo('n[íi]vel|level')),
      nota: decimal(campo('nota da calculadora|nota de la calculadora|calculator score')),
      zmove: zm != null ? !/nenhum|none|ningun|inicial|starter/i.test(zm) : null,
      zmoveInicial: zm != null && /inicial|starter/i.test(zm),
      aoe: aoe != null ? sim(aoe) : null,
    };
  }

  function especiePorNome(nome) {
    const n = String(nome ?? '').trim().toLowerCase();
    if (!n) return null;
    for (const [id, nm] of V?.nomePorEspecie ?? []) if (nm.toLowerCase() === n) return id;
    for (const [id, nm] of especiesNome) if (nm.toLowerCase() === n) return id;
    return null;
  }

  // -------------------------------------------------------------------------
  // Interface
  // -------------------------------------------------------------------------
  const ui = {};

  function status(msg, erro = false) {
    if (!ui.status) return;
    ui.status.textContent = msg;
    ui.status.classList.toggle('erro', erro);
  }

  function preencherListaEspecies() {
    ui.lista.replaceChildren();
    const nomes = [...new Set([...V.nomePorEspecie.values()])].sort((a, b) => a.localeCompare(b));
    for (const n of nomes) ui.lista.append(el('option', { value: n }));
  }

  function definirAlvo(dados, origem) {
    ui.especie.value = dados.nome ?? '';
    ui.nivel.value = dados.level ?? '';
    ui.nota.value = dados.nota ?? '';
    ui.shiny.checked = !!dados.shiny;
    if (dados.zmove != null) ui.zmove.checked = !!dados.zmove;
    if (dados.aoe != null) ui.aoe.checked = !!dados.aoe;
    ui.origem.textContent = origem ?? '';
    calcular();
  }

  function lerCampos() {
    const nome = ui.especie.value.trim();
    const speciesId = especiePorNome(nome);
    return {
      nome,
      speciesId,
      level: Math.max(1, Number(ui.nivel.value) || 100),
      nota: ui.nota.value === '' ? null : Number(String(ui.nota.value).replace(',', '.')),
      shiny: ui.shiny.checked,
      mega: /^mega /i.test(nome),
      zmove: ui.zmove.checked,
      aoe: ui.aoe.checked,
    };
  }

  function calcular() {
    if (!ui.resultado) return;
    alvo = lerCampos();
    ui.mega.textContent = alvo.mega ? 'Mega (pela espécie)' : '';
    const r = ui.resultado;
    r.replaceChildren();
    if (!V) return;
    if (!alvo.nome) { r.append(el('p', { class: 'sub' }, 'Cole a ficha, escolha um Pokémon de uma conta ou digite a espécie.')); return; }
    if (alvo.speciesId == null) { r.append(el('p', { class: 'aviso' }, `Não achei vendas de "${alvo.nome}" nos últimos ${V.janelaDias} dias.`)); return; }

    const res = avaliar(alvo);
    const cab = el('div', { class: 'pr-cabeca' },
      sprite(alvo.speciesId, alvo.nome, alvo.shiny, 96),
      el('div', {},
        el('div', { class: 'pr-nome' }, alvo.nome),
        el('div', { class: 'pr-tags' }, ...tags(alvo), el('span', { class: 'tag' }, `Nv ${num(alvo.level)}`),
          alvo.nota != null ? el('span', { class: 'tag' }, `Nota ${alvo.nota.toFixed(2)}`) : el('span', { class: 'tag fraco' }, 'sem nota'))));
    r.append(cab);

    if (res.vazio) {
      r.append(el('p', { class: 'aviso' }, 'Não há vendas parecidas o bastante (mesma espécie e mesmo tipo shiny/mega) para estimar.'));
      return;
    }

    const [lo, med, hi] = res.faixa.map((x) => Math.round(x));
    r.append(el('div', { class: 'pr-preco' },
      el('div', { class: 'pr-valor' }, `${num(med)} `, el('small', {}, 'Gemas')),
      el('div', { class: 'pr-faixa' }, `faixa provável: ${num(lo)} – ${num(hi)} Gemas`),
      el('div', { class: `pr-conf conf-${res.confianca.toLowerCase()}` },
        `Confiança ${res.confianca} · ~${num(Math.round(res.nUsado))} vendas comparáveis`
        + `${res.usouFamilia ? ' · inclui a família' : ''}${res.usouDescontados ? ' · inclui vendas com adicionais descontados' : ''}`)));

    const como = el('ul', { class: 'pr-como' });
    if (res.metodo === 'identicas') {
      como.append(el('li', {}, `Usei vendas da mesma espécie com os mesmos adicionais (mediana ponderada).`));
    } else if (res.base) {
      como.append(el('li', {}, `Pokémon sem adicionais: ${num(Math.round(res.base.faixa[1]))} Gemas (${num(Math.round(res.base.faixa[0]))} – ${num(Math.round(res.base.faixa[2]))}).`));
    }
    for (const d of res.detalhePremio) {
      const li = el('li', {}, `${d.rotulo}: +${num(Math.round(d.valor))} Gemas (média do mercado, ${num(d.n)} vendas).`);
      if (res.metodo === 'identicas') li.classList.add('fraco');
      como.append(li);
    }
    if (res.metodo === 'base-sem-premio') {
      como.append(el('li', { class: 'aviso' }, 'Poucas vendas para medir o valor do Z-Move/AoE: o preço pode estar baixo.'));
    }
    if (res.identicas && res.metodo !== 'identicas' && (alvo.zmove || alvo.aoe)) {
      como.append(el('li', {}, `Vendas desta espécie com os mesmos adicionais: mediana ${num(Math.round(res.identicas.mediana))} Gemas (~${num(Math.round(res.identicas.n))}).`));
    }
    if (alvo.nota == null) como.append(el('li', { class: 'aviso' }, 'Sem a nota, comparei só por espécie e nível: informe a nota para um preço melhor.'));
    como.append(el('li', { class: 'fraco' }, 'Vendas mais parecidas (nota e nível próximos) e mais recentes pesam mais.'));
    r.append(como);

    r.append(el('h3', {}, 'Vendas mais parecidas'));
    const tabela = el('table', { class: 'pr-tabela' },
      el('thead', {}, el('tr', {}, ...['', 'Pokémon', 'Nível', 'Nota', 'Adicionais', 'Preço', 'Quando'].map((h) => el('th', {}, h)))));
    const corpo = el('tbody');
    const c = V.c;
    for (const { i } of res.topo) {
      const nomeV = V.nomes[c.name[i]];
      const ad = [ c.zmove[i] && 'Z-Move', c.aoe[i] && 'AoE', c.refined[i] && 'Refino'].filter(Boolean).join(', ');
      corpo.append(el('tr', {},
        el('td', {}, sprite(c.speciesId[i], nomeV, !!c.shiny[i], 32)),
        el('td', {}, `${nomeV}${c.uncertain[i] ? ' *' : ''} `, c.shiny[i] ? el('span', { class: 'tag destaque' }, 'Shiny') : ''),
        el('td', {}, num(c.level[i])),
        el('td', {}, c.nota[i] != null ? c.nota[i].toFixed(2) : '—'),
        el('td', {}, ad || '—'),
        el('td', { class: 'num' }, num(c.price[i])),
        el('td', {}, haQuanto(V.at[i])),
      ));
    }
    tabela.append(corpo);
    r.append(tabela);
    if (res.topo.some(({ i }) => c.uncertain[i])) r.append(el('p', { class: 'fraco pequeno' }, '* adicionais da venda lidos depois; podem não ser exatos.'));
  }

  function tags(a) {
    return [a.shiny && 'Shiny', a.mega && 'Mega', a.zmove && 'Z-Move', a.aoe && 'AoE'].filter(Boolean).map((t) => el('span', { class: 'tag destaque' }, t));
  }

  function haQuanto(min) {
    const dif = Math.max(0, Date.now() / 60000 - min);
    if (dif < 60) return `há ${Math.round(dif)} min`;
    if (dif < DIA_MIN) return `há ${Math.round(dif / 60)} h`;
    return `há ${Math.round(dif / DIA_MIN)} d`;
  }

  // ---- Pokémon das contas ----
  function pedirPokemons() {
    const contaId = ui.conta.value;
    const wv = contas.get(contaId)?.jogo?.wv;
    ui.listaPk.replaceChildren(el('p', { class: 'sub' }, 'Lendo os Pokémon da conta…'));
    try { wv.send('pedirPokemons'); } catch {
      ui.listaPk.replaceChildren(el('p', { class: 'aviso' }, 'Abra essa conta e faça login primeiro.'));
    }
  }

  function aoPokemons(contaId, dados) {
    pokemonsDaConta.set(contaId, dados.lista ?? []);
    if (ui.conta?.value === contaId) pintarPokemons(dados.erro);
  }

  function pintarPokemons(erro) {
    const lista = pokemonsDaConta.get(ui.conta.value) ?? [];
    ui.listaPk.replaceChildren();
    if (erro) ui.listaPk.append(el('p', { class: 'aviso' }, `Erro ao ler: ${erro}`));
    if (!lista.length) {
      ui.listaPk.append(el('p', { class: 'sub' }, 'Nenhum Pokémon. A conta está logada? Clique em "Ler Pokémon".'));
      return;
    }
    const busca = ui.busca.value.trim().toLowerCase();
    const filtrados = lista
      .filter((p) => !busca || p.nome.toLowerCase().includes(busca) || (p.apelido ?? '').toLowerCase().includes(busca))
      .sort((a, b) => (b.shiny - a.shiny) || ((b.zmove + b.aoe) - (a.zmove + a.aoe)) || ((b.nota ?? 0) - (a.nota ?? 0)) || b.level - a.level)
      .slice(0, 300);
    for (const p of filtrados) {
      ui.listaPk.append(el('button', {
        class: 'pk-item', type: 'button',
        onclick: () => definirAlvo(p, `Da conta: ${cfg.contas.find((x) => x.id === ui.conta.value)?.nome ?? ''}`),
      },
      sprite(p.speciesId, p.nome, p.shiny, 40),
      el('span', { class: 'pk-txt' },
        el('b', {}, p.apelido || p.nome),
        el('small', {}, `Nv ${num(p.level)} · nota ${p.nota != null ? p.nota.toFixed(2) : '—'}`)),
      el('span', { class: 'pk-tags' }, ...tags(p))));
    }
  }

  function montar() {
    const painel = $('#painel-precificador');
    Object.assign(ui, {
      status: $('#pr-status', painel),
      ficha: $('#pr-ficha', painel),
      fichaAviso: $('#pr-ficha-aviso', painel),
      especie: $('#pr-especie', painel),
      lista: $('#pr-lista-especies', painel),
      nivel: $('#pr-nivel', painel),
      nota: $('#pr-nota', painel),
      shiny: $('#pr-shiny', painel),
      zmove: $('#pr-zmove', painel),
      aoe: $('#pr-aoe', painel),
      mega: $('#pr-mega', painel),
      origem: $('#pr-origem', painel),
      resultado: $('#pr-resultado', painel),
      conta: $('#pr-conta', painel),
      busca: $('#pr-busca', painel),
      listaPk: $('#pr-pokemons', painel),
    });

    for (const b of painel.querySelectorAll('[data-fonte]')) {
      b.addEventListener('click', () => {
        for (const x of painel.querySelectorAll('[data-fonte]')) x.classList.toggle('ativa', x === b);
        for (const x of painel.querySelectorAll('.pr-fonte')) x.hidden = x.id !== `pr-fonte-${b.dataset.fonte}`;
      });
    }

    ui.ficha.addEventListener('input', () => {
      const f = lerFicha(ui.ficha.value);
      ui.fichaAviso.textContent = '';
      if (!ui.ficha.value.trim()) return;
      if (!f) { ui.fichaAviso.textContent = 'Não reconheci a ficha. Use o botão "Copiar p/ ChatGPT" da ficha do Pokémon no jogo.'; return; }
      if (f.zmoveInicial) ui.fichaAviso.textContent = 'Este Z-Move é o TM do Inicial (metade do dano): não contei como Z-Move. Marque se quiser.';
      definirAlvo(f, 'Da ficha colada');
    });
    for (const campo of [ui.especie, ui.nivel, ui.nota]) campo.addEventListener('input', calcular);
    for (const campo of [ui.shiny, ui.zmove, ui.aoe]) campo.addEventListener('change', calcular);

    atualizarContas();
    ui.conta.addEventListener('change', () => pintarPokemons());
    $('#pr-ler', painel).addEventListener('click', pedirPokemons);
    ui.busca.addEventListener('input', () => pintarPokemons());
    $('#pr-atualizar', painel).addEventListener('click', () => { carregando = null; carregar(true); });
  }

  function atualizarContas() {
    if (!ui.conta) return;
    const atual = ui.conta.value;
    ui.conta.replaceChildren(...cfg.contas.map((c) => el('option', { value: c.id }, c.nome)));
    ui.conta.value = atual;
  }

  return { montar, carregar, aoPokemons, atualizarContas, lerFicha, avaliar: (a) => avaliar(a) };
})();
