'use strict';

// Login local do app.
//
// - A senha é guardada só como hash scrypt (com sal aleatório) em userData/auth.json.
// - No cadastro é gerado um segredo aleatório de recuperação. Ele vai para um arquivo
//   (.ppkey) que o usuário salva onde quiser, cifrado com AES-256-GCM usando uma chave
//   derivada (scrypt) da palavra-chave. O auth.json guarda só o hash desse segredo.
// - Para redefinir a senha é preciso ter o arquivo E a palavra-chave.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const KDF = { N: 2 ** 15, r: 8, p: 1, tamanho: 64 };
const MAXMEM = 128 * 1024 * 1024;
const TIPO_ARQUIVO = 'pocketpoke-recuperacao';

const normalizarUsuario = (u) => String(u ?? '').normalize('NFC').trim().toLowerCase();
const normalizarPalavra = (p) => String(p ?? '').normalize('NFC').trim().toLowerCase();
const b64 = (buf) => buf.toString('base64');
const deB64 = (s) => Buffer.from(String(s), 'base64');

async function derivar(segredo, sal, kdf = KDF) {
  return scrypt(String(segredo).normalize('NFC'), sal, kdf.tamanho, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: MAXMEM });
}

async function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  const hash = await derivar(senha, sal);
  return { alg: 'scrypt', ...KDF, sal: b64(sal), hash: b64(hash) };
}

async function conferirSenha(senha, reg) {
  if (!reg?.hash) return false;
  const esperado = deB64(reg.hash);
  const kdf = { N: reg.N, r: reg.r, p: reg.p, tamanho: esperado.length };
  const obtido = await derivar(senha, deB64(reg.sal), kdf);
  return obtido.length === esperado.length && crypto.timingSafeEqual(obtido, esperado);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();

async function cifrarRecuperacao(segredo, palavraChave, usuario) {
  const sal = crypto.randomBytes(16);
  const chave = (await derivar(normalizarPalavra(palavraChave), sal, { ...KDF, tamanho: 32 }));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', chave, iv);
  const dados = Buffer.concat([c.update(segredo), c.final()]);
  return {
    tipo: TIPO_ARQUIVO,
    versao: 1,
    usuario,
    criadoEm: new Date().toISOString(),
    aviso: 'Arquivo de recuperação do PocketPoke. Junto com a sua palavra-chave, permite redefinir a senha. Guarde em local seguro.',
    kdf: { alg: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p, sal: b64(sal) },
    cifra: { alg: 'aes-256-gcm', iv: b64(iv), tag: b64(c.getAuthTag()), dados: b64(dados) },
  };
}

async function decifrarRecuperacao(arquivo, palavraChave) {
  if (arquivo?.tipo !== TIPO_ARQUIVO || !arquivo.kdf || !arquivo.cifra) throw new Error('Este não é um arquivo de recuperação do PocketPoke.');
  const { kdf, cifra } = arquivo;
  const chave = await derivar(normalizarPalavra(palavraChave), deB64(kdf.sal), { N: kdf.N, r: kdf.r, p: kdf.p, tamanho: 32 });
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', chave, deB64(cifra.iv));
    d.setAuthTag(deB64(cifra.tag));
    return Buffer.concat([d.update(deB64(cifra.dados)), d.final()]);
  } catch {
    throw new Error('Palavra-chave incorreta para este arquivo.');
  }
}

function validarSenha(senha) {
  if (String(senha ?? '').length < 6) throw new Error('A senha precisa ter pelo menos 6 caracteres.');
}
function validarPalavra(p) {
  if (normalizarPalavra(p).length < 4) throw new Error('A palavra-chave precisa ter pelo menos 4 caracteres.');
}

function criarAuth({ pastaDados, escolherArquivoParaSalvar, escolherArquivoParaAbrir }) {
  const ARQ = path.join(pastaDados, 'auth.json');
  let falhas = 0;
  let bloqueadoAte = 0;

  const ler = () => { try { return JSON.parse(fs.readFileSync(ARQ, 'utf8')); } catch { return null; } };
  const gravar = (dados) => {
    fs.mkdirSync(path.dirname(ARQ), { recursive: true });
    fs.writeFileSync(`${ARQ}.tmp`, JSON.stringify(dados, null, 2), { mode: 0o600 });
    fs.renameSync(`${ARQ}.tmp`, ARQ);
  };

  // Limita tentativas erradas: depois de 5, espera crescente (30 s, 60 s, ... até 10 min).
  function checarEspera() {
    const resta = bloqueadoAte - Date.now();
    if (resta > 0) {
      const e = new Error(`Muitas tentativas. Tente de novo em ${Math.ceil(resta / 1000)} s.`);
      e.esperarMs = resta;
      throw e;
    }
  }
  function registrarFalha() {
    falhas++;
    if (falhas >= 5) bloqueadoAte = Date.now() + Math.min(10 * 60_000, 30_000 * 2 ** (falhas - 5));
  }

  async function salvarArquivoRecuperacao(usuario, palavraChave, nomeSugerido) {
    const segredo = crypto.randomBytes(32);
    const conteudo = await cifrarRecuperacao(segredo, palavraChave, usuario);
    const destino = await escolherArquivoParaSalvar(nomeSugerido);
    if (!destino) throw new Error('Escolha onde salvar o arquivo de recuperação para continuar.');
    fs.writeFileSync(destino, JSON.stringify(conteudo, null, 2), { mode: 0o600 });
    return { hash: b64(sha256(segredo)), arquivo: destino };
  }

  return {
    status() {
      const a = ler();
      return { cadastrado: !!a?.senha, usuario: a?.usuarioExibicao ?? null };
    },

    async cadastrar({ usuario, senha, palavraChave }) {
      if (ler()?.senha) throw new Error('Já existe um usuário cadastrado.');
      const exib = String(usuario ?? '').trim();
      if (exib.length < 3) throw new Error('O usuário precisa ter pelo menos 3 caracteres.');
      validarSenha(senha);
      validarPalavra(palavraChave);
      const rec = await salvarArquivoRecuperacao(exib, palavraChave, 'pocketpoke-recuperacao.ppkey');
      gravar({
        versao: 1,
        usuario: normalizarUsuario(exib),
        usuarioExibicao: exib,
        senha: await hashSenha(senha),
        recuperacao: { hash: rec.hash, criadoEm: new Date().toISOString() },
        criadoEm: new Date().toISOString(),
      });
      falhas = 0;
      return { ok: true, arquivo: rec.arquivo };
    },

    async entrar({ usuario, senha }) {
      checarEspera();
      const a = ler();
      if (!a?.senha) throw new Error('Nenhum usuário cadastrado.');
      const ok = normalizarUsuario(usuario) === a.usuario && await conferirSenha(senha, a.senha);
      if (!ok) { registrarFalha(); throw new Error('Usuário ou senha incorretos.'); }
      falhas = 0;
      return { ok: true, usuario: a.usuarioExibicao };
    },

    // Só a senha (usado ao sair da tela de descanso).
    async conferir(senha) {
      checarEspera();
      const a = ler();
      const ok = !!a?.senha && await conferirSenha(senha, a.senha);
      if (!ok) { registrarFalha(); throw new Error('Senha incorreta.'); }
      falhas = 0;
      return { ok: true };
    },

    async recuperar({ palavraChave, novaSenha }) {
      checarEspera();
      const a = ler();
      if (!a?.recuperacao?.hash) throw new Error('Nenhum usuário cadastrado.');
      validarSenha(novaSenha);
      const origem = await escolherArquivoParaAbrir();
      if (!origem) throw new Error('Selecione o arquivo de recuperação.');
      let arquivo;
      try { arquivo = JSON.parse(fs.readFileSync(origem, 'utf8')); } catch { throw new Error('Não consegui ler esse arquivo.'); }
      let segredo;
      try {
        segredo = await decifrarRecuperacao(arquivo, palavraChave);
      } catch (e) { registrarFalha(); throw e; }
      const esperado = deB64(a.recuperacao.hash);
      const obtido = sha256(segredo);
      if (!crypto.timingSafeEqual(obtido, esperado)) {
        registrarFalha();
        throw new Error('Este arquivo de recuperação não é o deste cadastro (talvez seja um arquivo antigo).');
      }
      a.senha = await hashSenha(novaSenha);
      gravar(a);
      falhas = 0;
      return { ok: true, usuario: a.usuarioExibicao };
    },

    async trocarSenha({ senhaAtual, novaSenha }) {
      await this.conferir(senhaAtual);
      validarSenha(novaSenha);
      const a = ler();
      a.senha = await hashSenha(novaSenha);
      gravar(a);
      return { ok: true };
    },

    // Gera um novo arquivo de recuperação (com nova palavra-chave). O arquivo antigo deixa de valer.
    async novoArquivoRecuperacao({ senhaAtual, palavraChave }) {
      await this.conferir(senhaAtual);
      validarPalavra(palavraChave);
      const a = ler();
      const rec = await salvarArquivoRecuperacao(a.usuarioExibicao, palavraChave, 'pocketpoke-recuperacao.ppkey');
      a.recuperacao = { hash: rec.hash, criadoEm: new Date().toISOString() };
      gravar(a);
      return { ok: true, arquivo: rec.arquivo };
    },
  };
}

module.exports = { criarAuth };
