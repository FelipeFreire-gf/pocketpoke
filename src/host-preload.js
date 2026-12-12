'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pp', {
  lerConfig: () => ipcRenderer.invoke('config:ler'),
  salvarConfig: (cfg) => ipcRenderer.invoke('config:salvar', cfg),
  abrirExterno: (url) => ipcRenderer.invoke('app:abrirExterno', url),
  aoAbrirPagina: (fn) => ipcRenderer.on('abrir-pagina', (_ev, dados) => fn(dados)),
  vendas: (forcar) => ipcRenderer.invoke('dados:vendas', forcar),
  especies: () => ipcRenderer.invoke('dados:especies'),
  aoAtalhoConta: (fn) => ipcRenderer.on('atalho-conta', (_ev, n) => fn(n)),
});
