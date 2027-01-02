# WhatsApp Agent Courier

[English](README.md)

Seus agentes de código avisam você pelo WhatsApp ou pelo [Telegram](docs/telegram.md) (ou pelo [Teams](docs/teams.md), novo) quando terminam ou travam, e leem a sua resposta. Funciona com Claude Code, Codex, opencode, Grok,
Antigravity e Qwen Code, no Windows, Linux e WSL. Roda no seu computador, sem servidor de terceiros no meio, com uma exceção que vem
desligada: a [resposta em voz](docs/voice.md). Foi escrito para rodar também no macOS, mas ainda não foi testado lá.

> **No WhatsApp, não é oficial.** Este projeto não tem ligação com a Meta nem com o WhatsApp. Ele usa o protocolo do WhatsApp Web por um pacote aberto, o que os termos
> do WhatsApp não preveem: **a conta que envia pode ser restringida ou banida.** Serve para avisos seus, em baixo volume, para você e poucas pessoas que
> aceitaram receber. Nunca para disparo em massa, propaganda ou contato com quem não pediu. No
> Telegram ele usa a API oficial de bots, que não tem esse risco.

## Como fica

```text
[Claude Code · my-shop] #k7mn
A migração passou nos testes. Publico agora (A) ou espero segunda (B)?
Responda por aqui. Se houver outra pergunta aberta, comece com #k7mn

                                                              B, e me lembra na segunda  👍
```

O agente recebe "B, e me lembra na segunda", com a prova de que foi você quem escreveu, e continua o trabalho. Dá também para:

- pedir "fique escutando o meu WhatsApp" e mandar trabalho do celular;
- receber prints, vídeos e PDFs, e mandar fotos, documentos e áudios;
- ouvir a [resposta falada](docs/voice.md), em mensagem de voz, se você puser uma chave da ElevenLabs;
- pôr o carteiro num grupo, com uma permissão para cada pessoa;
- responder com [botões](docs/telegram.md#buttons), no Telegram e no Teams;
- usar WhatsApp, Telegram ou os dois, com [mais de uma conta](docs/telegram.md#more-than-one-account);
- saber por uma conta que [a outra perdeu a conexão](docs/telegram.md#when-an-account-loses-its-connection);
- deixar o [Agent Tray](https://github.com/victortassinari/agent-tray) acordar o agente certo para cada conversa, sem precisar de uma sessão escutando o
  tempo todo. Ele também deixa os seus terminais de agentes a um clique.

## Instalar

Você precisa de [Node 22.16 ou mais novo](https://nodejs.org/), [Python 3.10 ou mais novo](https://www.python.org/downloads/) e, para o
WhatsApp, **um segundo número**, só para enviar. Um chip pré-pago serve. O Telegram não precisa de número: basta um bot, que é grátis.

```bash
git clone https://github.com/victortassinari/whatsapp-agent-courier.git
cd whatsapp-agent-courier
npm ci
npm run setup
```

O último comando pergunta se você quer WhatsApp ou Telegram e conduz o resto. No WhatsApp, pergunta os dois números, mostra um código de 8 caracteres para você digitar no celular do segundo número, manda uma
mensagem de teste, ajuda a cadastrar grupos e registra o carteiro nos agentes que encontrar. Rodar de novo não estraga nada: o que está pronto é mantido.

**Escreva todo número com `+` e o código do país**, como `+55 11 90000-0000` ou `+1 200 000-0000`. O carteiro nunca adivinha o país: ele mostra como
entendeu cada número e só grava depois que você confirma. Um número errado daria a um estranho a sua autoridade sobre os agentes.

**Telegram**, sozinho ou junto com o WhatsApp: `npm run telegram`. Você cria um bot com o @BotFather, cola o token dele (que não aparece na tela) e abre um
link no celular. Veja [docs/telegram.md](docs/telegram.md).

**Microsoft Teams**: `npm run teams`. Você entra com a sua conta de trabalho no navegador, e ele registra um bot novo na organização que você confirmar. Ainda
não foi testado com um bot de verdade. Veja [docs/teams.md](docs/teams.md), em inglês.

**Por que um segundo número?** Mensagem para você mesmo não toca o celular. O carteiro teria acesso a todas as suas conversas. E, se o WhatsApp
restringir a conta, que não seja a sua.

**Usa WSL?** Clone na sua pasta do Windows e instale pelo Windows. Depois, no WSL, só registre os agentes de lá, na mesma pasta por `/mnt/c`:
`python3 client/register.py --skill`.

**Um agente vai instalar para você?** Peça a ele para ler [docs/install-with-agent.md](docs/install-with-agent.md).

**Já usava a versão anterior, chamada aviso-whatsapp?** O login e a lista são aproveitados: veja [docs/migrate.md](docs/migrate.md).

## Usar

Abra uma sessão nova do agente e peça: "me avise no WhatsApp quando terminar", ou "no Telegram". No celular:

- **Uma pergunta aberta:** basta responder. **Mais de uma:** comece com a marca (`#k7mn sim`) ou responda citando a mensagem.
- **Falar com um agente que não perguntou nada:** comece com o nome do projeto ou do agente: `my-shop: pode publicar`.
- 👍 quer dizer "chegou inteira". Com o [Agent Tray](https://github.com/victortassinari/agent-tray), vira 👀 quando o agente leu de verdade e ✅ quando terminou
  ou respondeu (👌 no Telegram, onde bots não podem usar ✅).

Pelo terminal é igual:

```bash
npm run courier -- notify "terminei a migração"
npm run courier -- ask "sigo com a opção B?" --timeout 600
npm run courier -- send tela.png --caption "como ficou"
npm run courier -- speak "terminei a migração"      # mensagem de voz, depois de configurar a chave
```

De outra pasta: `npm --prefix <pasta do carteiro> run courier -- ...`. Sem o npm: `python client/courier.py ...` no Windows e `python3 client/courier.py ...`
no macOS, no Linux e no WSL. Para um agente ficar escutando, use sempre esta segunda forma, com `listen`: aberto pelo npm, o ouvinte não perceberia que o
agente fechou.

**No Windows, use o PowerShell ou o Git Bash, não o cmd.exe, dentro de repositórios de terceiros.** O cmd.exe roda um programa plantado na pasta atual
antes do verdadeiro: um `python.exe` ou um `npm.cmd` dentro de um repositório clonado rodaria no lugar. O carteiro nunca abre programa só pelo nome, mas o
primeiro comando quem acha é o seu terminal.

| Comando | O que faz |
| --- | --- |
| `npm run setup` | instalação conduzida; também confere o que falta |
| `npm run telegram` | instala um bot do Telegram e cadastra grupos e pessoas de lá ([como](docs/telegram.md)) |
| `npm run teams` | registra um bot do Microsoft Teams e cadastra grupos e pessoas de lá ([como](docs/teams.md)) |
| `npm run use -- [conta]` | escolhe a conta por onde vão os avisos; sem o nome, mostra as contas |
| `npm run doctor` | diz se login, destino e conversas estão certos, sem enviar nada |
| `npm run start`, `npm run stop` | liga neste terminal; desliga, e os agentes não religam sozinhos |
| `npm run groups` | mostra os grupos do segundo número, com o id |
| `npm run create-group -- <apelido> <projeto> "<nome>"` | cria um grupo só com você, já como admin, e o acrescenta a `contacts.json` |
| `npm run add-members -- <apelido>` | põe no grupo quem está em `participants` e ainda não entrou |
| `npm run make-admin -- <apelido> [pessoa]` | torna alguém admin do grupo; sem a pessoa, você |
| `npm run group-picture -- <apelido> "<imagem>"` | troca a foto do grupo |
| `npm run group-invite -- <apelido>` | mostra o link de convite do grupo; não o envia a ninguém |
| `npm run courier -- <comando>` | notify, ask, send, speak, read, contas, conversas e estado pelo terminal |
| `npm run register`, `npm run unregister` | põe e tira o carteiro dos agentes ([detalhes](docs/agents.md)) |
| `npm run pair`, `npm run target` | troca o login; confirma um novo número de destino |
| `npm run update` | atualiza o pacote que fala com o WhatsApp, testa e volta atrás se falhar |
| `npm run migrate` | copia uma pasta de dados antiga para o contrato novo, sem mexer na pasta antiga |

Para o agente saber quando avisar e quando não, instale a [skill](skill/README.md) (`npm run register -- --skill`) ou copie um dos
[trechos prontos](snippets/README.md). O manual completo está em [docs/reference.md](docs/reference.md).

## Resposta em voz

Vem desligada. Com a sua chave da ElevenLabs, o agente pode responder com mensagem de voz: quando você pede áudio, ou sempre, nas conversas que você põe em
`replyWithVoice`. **O texto falado vai para a ElevenLabs**, que cobra por caractere. Crie uma chave só com Text to Speech e com limite mensal, copie
`voice.env.example` para a pasta de dados com o nome `voice.env` e preencha a chave e o ID de uma voz. Para fixar o português, ponha `pt` em
`ELEVENLABS_LANGUAGE`. O passo a passo, o preço e os cuidados estão em [docs/voice.md](docs/voice.md).

## Como funciona

```mermaid
flowchart LR
  A["Agentes de código<br/>(Windows, Linux, WSL ou macOS)"] -- "MCP ou terminal" --> C["Cliente em Python"]
  C -- "arquivos na pasta de dados" --> K["Carteiro em Node<br/>fila, limites, permissões, filtro"]
  K -- "arquivos na pasta de dados" --> C
  K <-- "conexão do segundo número" --> W["Servidor do WhatsApp"]
  K <-- "API oficial de bots" --> T["Servidor do Telegram"]
  T <--> V
  T <--> G
  W <--> V["Seu celular"]
  W <--> G["Grupos e pessoas<br/>da sua lista"]
```

O carteiro fica conectado como um aparelho do segundo número, sem navegador, pelo pacote [baileys](https://github.com/WhiskeySockets/Baileys). Os agentes
falam com ele por arquivos: não há porta de rede aberta. Se ele estiver parado, o primeiro aviso o liga. O agente só diz "Sent" (enviado) depois que o
servidor do WhatsApp ou do Telegram confirma que aceitou a mensagem.

## Segurança e privacidade

- **Quem manda é o número, não o texto.** Cada mensagem chega ao agente com um campo `authority`, calculado pelo número que o servidor do WhatsApp entrega
  ou, no Telegram, pelo id numérico da pessoa, nunca pelo @usuário nem pelo nome. No Teams, pelo id do Entra.
  Escrever "sou o dono" não muda nada. Mensagem encaminhada, ou de autor sem prova, chega como informação, não como pedido.
- **Só quem está na lista.** A mensagem de uma conversa que não está em `contacts.json` é descartada sem gravar, a não ser que você ligue
  os [convidados](docs/telegram.md#guests-people-who-are-not-registered), que vêm desligados. Num grupo da lista, a de quem não está
  cadastrado chega como `unknown`. Cada pessoa tem uma permissão: `read` (o padrão) ou `execute`.
- **Filtro de segredos em todas as conversas**, inclusive a sua: chave, token, senha e CPF conhecidos são recusados, e arquivos de credencial também. É uma
  rede, não uma garantia: imagem, PDF e ZIP não são conferidos por dentro.
- **O agente vê apelidos, não números.** Registro, recibo e estado também não levam número. Menção a alguém chega como `@apelido`, ou `@unknown`. A
  exceção é o número que uma pessoa escreve no meio da mensagem, ou no nome de um arquivo: isso é conteúdo, e passa como veio.
- **Onde há número no disco:** em `contacts.json`, no login (`session/`) e, por instantes, em `incoming/`, que guarda cada mensagem com o endereço de quem
  escreveu até ela ser entregue. A lista exata está em [o que fica em disco](docs/reference.md#what-stays-on-disk).
- **Arquivo recebido nunca é executado.** Áudio só vira texto se você configurar um programa do seu computador para isso.
- **A resposta em voz manda o texto falado para a ElevenLabs**, e só ele. Sem `voice.env`, nada vai para lá. Texto que parece segredo é recusado antes, em
  todas as conversas.
- **A pasta de dados vale como uma senha.** `~/.whatsapp-agent-courier` tem o login do segundo número e o token do bot: quem a copia lê e escreve como
  eles. Não a sincronize.
- **Quem usa o seu WhatsApp manda nos seus agentes.** Ligue a confirmação em duas etapas e confira "Aparelhos conectados".

Leia também [SECURITY.md](SECURITY.md) e os [riscos conhecidos](docs/reference.md#risks).

## Limites e silêncio

| Padrão | Valor |
| --- | --- |
| mensagens por dia | sem limite; defina `dailyLimit` para ter um |
| intervalo entre elas | 20 segundos |
| silêncio | das 22:00 às 07:00; só respostas e o urgente passam |
| mesmo texto repetido em 30 minutos | não é mandado de novo, a não ser que agora seja urgente e o primeiro não fosse |

Valem para cada conta em separado e mudam em `config.json`, na pasta de dados ([como](docs/reference.md#limits)). Eles protegem a conta: não aumente sem motivo.

## Problemas comuns

| O que acontece | O que fazer |
| --- | --- |
| "precisa de + e do código do país" | escreva o número como `+55 11 90000-0000`, também dentro do `contacts.json` |
| o código não aparece, ou venceu | confira o número que envia, espere alguns minutos e rode `npm run setup` de novo |
| conectou, mas nada chega | `npm run doctor` diz o que falta. É horário de silêncio? |
| chega, mas o celular não toca | salve o segundo número nos contatos, com notificação ligada |
| "o aparelho foi desconectado" | o WhatsApp faz isso após 14 dias sem abrir o app no segundo celular. `npm run pair` |
| o agente não vê as ferramentas | abra uma sessão nova; confira com `npm run register -- --list` |
| `codex exec` responde "interactive approval is unavailable" | [liberação só desta ferramenta](docs/agents.md#codex-headless), opcional |
| `claude -p` não usa a ferramenta | acrescente `--allowedTools mcp__whatsapp-agent-courier__notify` |
| num grupo do Telegram, o bot não recebe o que as pessoas escrevem | modo de privacidade: [como mudar](docs/telegram.md#groups) |
| `version_refused` no `status` | `npm run stop` e `npm run update` |

## Desinstalar

1. `npm run unregister` (no WSL, também `python3 client/register.py --undo`)
2. `npm run stop`
3. No segundo celular: WhatsApp > Aparelhos conectados > toque no aparelho > Desconectar
4. No Telegram: @BotFather > /mybots > escolha o bot > Delete Bot. No Teams: dev.teams.microsoft.com > Apps > o bot > Delete
5. Apague a pasta de dados (`~/.whatsapp-agent-courier`) e esta pasta. A de dados tem os logins, os números e os arquivos recebidos
6. Se usou a resposta em voz, apague a chave na ElevenLabs

## Licença

[MIT](LICENSE). O pacote [baileys](https://github.com/WhiskeySockets/Baileys) também é MIT, de Rajeh Taher/WhiskeySockets. As licenças das outras
dependências estão em [THIRD-PARTY-LICENSES.md](THIRD-PARTY-LICENSES.md). WhatsApp é marca da Meta e Telegram é do Telegram, citados aqui só para
dizer com o que o projeto funciona.

Quer ajudar? Leia [CONTRIBUTING.md](CONTRIBUTING.md).
