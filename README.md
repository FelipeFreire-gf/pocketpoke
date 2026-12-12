# PocketPoke

App desktop (Electron) para jogar até **4 contas do PokeIdle** (pokeidle.io) numa única janela.

## Download

Baixe a versão mais recente na página de [Releases](https://github.com/FelipeFreire-gf/pocketpoke/releases/latest):

- **Windows**: `PocketPoke-<versão>-win-x64.exe` (instalador). O instalador não tem assinatura digital, então o
  SmartScreen pode avisar; clique em *Mais informações* → *Executar assim mesmo*.
- **Linux**: `PocketPoke-<versão>-linux-x86_64.AppImage`. Dê permissão de execução e abra:
  ```bash
  chmod +x PocketPoke-*.AppImage
  ./PocketPoke-*.AppImage
  ```

## Rodar a partir do código

Precisa do [Node.js](https://nodejs.org) (LTS).

```bash
npm install
npm start
```

### Gerar os pacotes

```bash
npm run dist:linux   # dist/PocketPoke-<versão>-linux-x86_64.AppImage
npm run dist:win     # dist/PocketPoke-<versão>-win-x64.exe (melhor rodar no Windows)
```

Para publicar uma versão nova: atualize `version` no `package.json`, faça o commit e envie uma tag
(`git tag v1.2.3 && git push origin v1.2.3`). O GitHub Actions (`.github/workflows/release.yml`) gera os
dois pacotes, cada um no seu sistema, e cria a release.

## Recursos

- **Login do app**: na primeira vez você cria usuário, senha e uma **palavra-chave**, e escolhe onde salvar o
  **arquivo de recuperação** (`.ppkey`). Se esquecer a senha, redefine com o arquivo + a palavra-chave.
- **Tela de descanso**: depois de X minutos sem mexer no app (ou quando o computador é bloqueado/suspenso),
  aparece a tela de descanso; para voltar, clique e digite a senha. O jogo e as automações continuam rodando.
  Configure pela **engrenagem ⚙** no canto inferior direito (tempo, ligar/desligar, bloquear agora, trocar senha,
  gerar novo arquivo de recuperação).
- **Login com Google**: o Google não permite login dentro de apps, então o botão *Login com Google* do jogo
  (ou o botão **G Login Google** da conta) abre o pokeidle.io no seu navegador. Depois de entrar, clique no
  favorito **"Enviar para o PocketPoke"** (criado uma única vez) e o app aplica o login na conta sozinho. O login
  chega por um receptor local (`127.0.0.1:47831`), que só fica ligado enquanto o app está esperando.
- **Atualização automática** (a partir da 1.2.1): o app procura versões novas nas releases do GitHub, baixa em
  segundo plano e mostra **"Reiniciar e atualizar"** no menu lateral. Se você não reiniciar, a versão nova é
  instalada quando o app for fechado.
- **Nome das contas**: passe o mouse sobre uma conta no menu e clique no lápis ✎ para cadastrar o e-mail e
  escolher o nome que aparece no menu.
- **4 contas no menu lateral**: cada conta roda numa sessão isolada (`persist:conta1` … `persist:conta4`),
  com cookies e login separados. Você faz login uma vez e o jogo mantém a sessão.
  Troque de conta pelo menu ou com **Ctrl+1…4**. As contas em segundo plano continuam rodando (o app
  desliga a economia de energia do Chromium para as abas ocultas).
- **E-mail por conta**: em *Configurar contas* defina nome e e-mail de cada uma. O e-mail é preenchido
  na tela de login. A senha não é salva pelo app.
- **Páginas externas / votação**: o botão de votar do jogo (e qualquer link que abra uma nova janela)
  abre como uma **aba dentro da própria conta**, na mesma sessão. Também dá para abrir qualquer URL pela
  barra no topo da conta. Login com Google/Discord abre numa janela própria.
- **Hunt**: menu com o guia que o comando `/hunt` do jogo abre (pokeidleguide.io/#hunt), a calculadora
  de XP e o site de hunts (`/site`).
- **Precificador**: estima quanto pedir em **Gemas** por um Pokémon, a partir das vendas do mercado dos
  últimos 30 dias. Considera espécie, nível, nota, shiny, Mega, Z-Move e AoE. Dá para escolher o Pokémon direto
  de uma conta logada (nota calculada com a fórmula do próprio jogo; Z-Move/AoE detectados) ou colar a ficha
  ("Copiar p/ ChatGPT"). Mostra preço sugerido, faixa provável, confiança e as vendas mais parecidas, com sprites
  da [PokeAPI](https://github.com/PokeAPI/sprites).
- **Automação de compras** (por conta): Pokébolas, Poções e Revives. Para cada uma, você escolhe
  **qual item** comprar, a **quantidade** e o **limite** ("comprar quando tiver ≤ N"; 0 = quando acabar).
  Se não houver coins para tudo, compra o máximo possível. A lista de itens e preços vem do próprio jogo
  quando a conta está logada.

## Segurança do login

- A senha nunca é guardada: só um hash **scrypt** com sal aleatório (`auth.json` na pasta de dados do app).
- O arquivo de recuperação guarda um segredo aleatório cifrado com **AES-256-GCM**, com chave derivada da
  palavra-chave (scrypt). O app guarda só o hash desse segredo, então o arquivo sozinho ou a palavra-chave
  sozinha não bastam. Gerar um arquivo novo invalida o anterior.
- Depois de 5 tentativas erradas, o app espera cada vez mais antes de aceitar outra (30 s, 1 min, ... até 10 min).
- É um bloqueio de **acesso ao app**: os logins do jogo ficam salvos na pasta de dados do app como em qualquer
  navegador, sem criptografia extra.

## Como a automação funciona

`src/game-preload.js` instala, antes dos scripts do jogo, um observador no WebSocket da página. Ele lê
as mensagens `welcome`/`estado` (inventário `balls`/`items` e `gold`) e, quando um item configurado
fica no limite, envia a mesma mensagem que o botão de comprar da loja envia:
`{ t: 'shop.buy', kind: 'ball' | 'item', id, qty }`. Entre tentativas há uma espera (6 s, dobrando até
60 s se a compra não surtir efeito).

Se uma atualização do jogo mudar esse protocolo, a automação para de comprar, mas o resto do app continua
funcionando.

## Como o precificador calcula

1. **Pokémon sem adicionais**: mediana ponderada das vendas da mesma espécie (mesmo shiny/Mega) sem Z-Move/AoE.
   Vendas com nota e nível parecidos e mais recentes pesam mais. Se houver poucas, usa também vendas da espécie com
   adicionais (descontando o valor deles) e, por último, o resto da família.
2. **Adicionais**: o valor do Z-Move, do AoE ou dos dois é medido no mercado como "preço da venda − preço da mesma
   espécie sem adicionais", com mais peso para os últimos 7 dias.
3. Se existem pelo menos ~5 vendas da mesma espécie **com os mesmos adicionais**, o preço vem direto delas.

As vendas vêm da base pública do Precificador do Brião (`briaoale.github.io/tools/precos.json`, atualizada
diariamente). O app guarda uma cópia em cache por 3 horas; o botão "Atualizar dados" força o download.

## Estrutura

```
src/main.js          processo principal: janela, sessões, popups, config, login e tela de descanso
src/auth.js          senha (scrypt) e arquivo de recuperação (AES-256-GCM)
src/host-preload.js  ponte segura entre a interface e o processo principal
src/game-preload.js  injeção na aba do jogo (leitura do inventário + compras)
src/ui/              interface (menu lateral, abas, painéis de Hunt/Precificador/Automação/Config)
src/ui/precificador.js  cálculo do preço, leitura da ficha e tela do precificador
src/ui/seguranca.js     tela de login, tela de descanso e configurações (engrenagem)
src/ui/importar.js      login com Google pelo navegador (favorito + receptor local)
```

Para depurar: `PP_DEBUG=1 npm start` mostra no terminal as mensagens que a interface recebe das contas.

## Créditos

- Desenvolvido por Felipe Freire com a ajuda do [Claude](https://claude.com/claude-code) (Anthropic), que
  escreveu boa parte do código.
- Vendas do mercado: base pública do Precificador do Brião (briaoale.github.io/tools).
- Sprites: [PokeAPI/sprites](https://github.com/PokeAPI/sprites).
- Projeto independente, sem relação com os criadores do PokeIdle. Pokémon e os nomes relacionados pertencem
  aos seus donos.

## Licença

GPL-2.0 (veja `LICENSE`).
