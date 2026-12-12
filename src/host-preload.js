'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pp', {
  lerConfig: () => ipcRenderer.invoke('config:ler'),
  salvarConfig: (cfg) => ipcRenderer.invoke('config:salvar', cfg),
  abrirExterno: (url) => ipcRenderer.invoke('app:abrirExterno', url),
  aoAbrirPagina: (fn) => ipcRenderer.on('abrir-pagina', (_ev, dados) => fn(dados)),
  vendas: (forcar) => ipcRenderer.invoke('dados:vendas', forcar),
  especies: () => ipcRenderer.invoke('dados:especies'),
  auth: {
    status: () => ipcRenderer.invoke('auth:status'),
    cadastrar: (d) => ipcRenderer.invoke('auth:cadastrar', d),
    entrar: (d) => ipcRenderer.invoke('auth:entrar', d),
    recuperar: (d) => ipcRenderer.invoke('auth:recuperar', d),
    desbloquear: (senha) => ipcRenderer.invoke('auth:desbloquear', { senha }),
    trocarSenha: (d) => ipcRenderer.invoke('auth:trocarSenha', d),
    novoArquivo: (d) => ipcRenderer.invoke('auth:novoArquivo', d),
  },
  bloquear: () => ipcRenderer.invoke('descanso:bloquear'),
  aoBloquear: (fn) => ipcRenderer.on('descanso:bloquear', () => fn()),
  importar: {
    iniciar: (contaId, abrirNavegador) => ipcRenderer.invoke('importar:iniciar', { contaId, abrirNavegador }),
    cancelar: () => ipcRenderer.invoke('importar:cancelar'),
    copiar: (texto) => ipcRenderer.invoke('importar:copiar', texto),
    aoPedido: (fn) => ipcRenderer.on('importar:pedido', (_ev, d) => fn(d)),
    aoRecebido: (fn) => ipcRenderer.on('importar:recebido', (_ev, d) => fn(d)),
    aoErro: (fn) => ipcRenderer.on('importar:erro', (_ev, d) => fn(d)),
    aoExpirou: (fn) => ipcRenderer.on('importar:expirou', (_ev, d) => fn(d)),
  },
  versao: () => ipcRenderer.invoke('app:versao'),
  aoAtualizacaoPronta: (fn) => ipcRenderer.on('atualizacao:pronta', (_ev, d) => fn(d)),
  instalarAtualizacao: () => ipcRenderer.invoke('atualizacao:instalar'),
  aoAtalhoConta: (fn) => ipcRenderer.on('atalho-conta', (_ev, n) => fn(n)),
});
