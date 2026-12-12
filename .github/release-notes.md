## PocketPoke 1.2

### Novidades

- **Login do app**: na primeira vez você cria usuário e senha. A senha é guardada só como hash (scrypt).
- **Recuperação de senha**: no cadastro você define uma **palavra-chave** e escolhe onde salvar o **arquivo de recuperação** (`.ppkey`). Para redefinir a senha, são necessários o arquivo **e** a palavra-chave.
- **Tela de descanso**: depois de X minutos sem mexer no app (ou quando o computador é bloqueado/suspenso), aparece um relógio com Pokémon passeando. Para voltar, clique e digite a senha. O jogo e as automações continuam rodando por trás.
- **Engrenagem ⚙** no canto inferior direito: liga/desliga a tela de descanso, define o tempo, "Bloquear agora", trocar senha e gerar um novo arquivo de recuperação.
- **Nome das contas**: clique no lápis ✎ ao lado de uma conta no menu para cadastrar o e-mail e escolher o nome (o app sugere o começo do e-mail).

### Atualizando da 1.0

Ao abrir a 1.2 pela primeira vez, o app pede para criar o acesso. Contas, automações e logins do jogo continuam como estavam.

### Downloads

| Sistema | Arquivo |
|---|---|
| Windows | `PocketPoke-1.2.0-win-x64.exe` (instalador) |
| Linux | `PocketPoke-1.2.0-linux-x86_64.AppImage` |

**Windows:** o instalador não tem assinatura digital, então o SmartScreen pode avisar. Clique em *Mais informações* → *Executar assim mesmo*.

**Linux:** `chmod +x PocketPoke-*.AppImage` e abra.

> Projeto independente, sem relação com os criadores do PokeIdle.
