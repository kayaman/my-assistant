/** Strings for the landing area; keys start with "landing.". */
export const en = {
  // Sign-in (landing page and the gate)
  'landing.signIn': 'Sign in',
  'landing.signIn.google': 'Sign in with Google',
  'landing.signIn.apple': 'Sign in with Apple',
  'landing.open': 'Open {brand}',
  'landing.bar.open': 'Open',

  // Page frame
  'landing.title': '{brand} — your prompts, notes and skills, ready for Claude',
  'landing.skip': 'Skip to content',
  'landing.brandTop': '{brand}, top of page',
  'landing.nav.label': 'This page',
  'landing.nav.how': 'How it works',
  'landing.nav.features': 'What’s in it',
  'landing.nav.connect': 'Connect AI',
  'landing.nav.faq': 'Questions',
  'landing.footer.label': 'Footer',
  'landing.footer.text':
    'Your prompts, ready to fill in and send to Claude, with their files and notes.',

  // Hero
  'landing.hero.pill': 'Works with Claude, ChatGPT and Claude Code',
  'landing.hero.title1': 'Write it once.',
  'landing.hero.title2': 'Run it by name.',
  'landing.hero.lede':
    '{brand} is a library for the prompts, skills and notes you use again and again. Leave a {blank} for each part that changes, connect Claude, ChatGPT or Claude Code once, and ask for any prompt by name.',
  'landing.hero.blankWord': '{{blank}}',
  'landing.hero.works':
    'Works with Claude on the web, desktop and phone, Claude Code, ChatGPT and any MCP client. Use it in the browser, install it as an app, or on Android.',
  'landing.strip.label': 'Works with',
  'landing.strip.lead': 'Connect it to',
  'landing.strip.anyClient': 'any MCP client',

  // How it works
  'landing.how.title': 'Write it once. Connect once. Then just ask.',
  'landing.how.intro': 'Three steps, and the second one you only do once.',
  'landing.how.write.title': 'Write it once',
  'landing.how.write.body':
    'Save a prompt in your library and put each part that changes in double braces, like {example}. Attach the files it needs; they travel with it.',
  'landing.how.write.example': '{{company}}',
  'landing.how.connect.title': 'Connect your AI',
  'landing.how.connect.body':
    'Add one server URL to Claude, ChatGPT or Claude Code and sign in with the same account. There’s no key or secret to copy.',
  'landing.how.run.title': 'Run it by name',
  'landing.how.run.body':
    'Ask for “prompt cover letter”. Your AI reads the prompt, asks you for each blank and gets to work, with your files and notes at hand.',

  // Features
  'landing.features.title': 'Everything a prompt needs, kept with it, on every device.',
  'landing.features.prompts.title': 'Prompts with blanks',
  'landing.features.prompts.body':
    'Fill in the fields on a prompt’s page and copy it, or open it straight in Claude. Files embedded in a prompt go with it.',
  'landing.features.skills.title': 'Skills in Claude’s format',
  'landing.features.skills.body':
    'A skill is a folder in Skills holding a SKILL.md and its files. Claude uses it when your request matches; download it as a .zip whenever you need it elsewhere.',
  'landing.features.notes.title': 'Notes that link up',
  'landing.features.notes.body':
    'Link notes with [[brackets]], embed files with ![[name]], keep today’s note, and see every open task in one list.',
  'landing.features.files.title': 'Files travel along',
  'landing.features.files.body':
    'Drag images, PDFs and documents into a note or prompt, or upload them into any folder.',
  'landing.features.offline.title': 'Works offline',
  'landing.features.offline.body':
    'Install it from the browser or on Android. Notes you’ve opened stay readable offline and sync when you’re back.',
  'landing.features.shared.title': 'Shared libraries',
  'landing.features.shared.body':
    'Invite people into a library, or publish a single note as a link anyone can read.',
  'landing.features.safe.title': 'Safe to connect',
  'landing.features.safe.body':
    'A connected AI can search, read, create and update. It can’t delete anything or change who a library is shared with, and you can revoke it at any time.',
  'landing.features.export.title': 'Yours to take with you',
  'landing.features.export.body':
    'Export a library as a .zip whenever you like. Deleted things wait in Trash first.',

  // Connect AI
  'landing.connect.title': 'Connect once. Every library comes along.',
  'landing.connect.intro': 'Connect once, and your AI can use every library you belong to.',
  'landing.connect.serverUrl': 'Server URL',
  'landing.connect.clientId': 'Client ID',
  'landing.connect.copyUrl': 'Copy server URL',
  'landing.connect.copyClientId': 'Copy client ID',
  'landing.connect.copyCommand': 'Copy Claude Code command',
  'landing.connect.publicId':
    'The client ID is public — there is no client secret to enter anywhere below.',
  'landing.connect.afterSignIn':
    'Sign in, then open {settings} — it shows this deployment’s exact server URL, client ID and commands for Claude on the web, desktop and mobile, Claude Code, ChatGPT and other MCP clients.',
  'landing.connect.settingsPath': 'Settings → Connect AI',
  'landing.connect.copyFailed': 'Couldn’t copy. Select the text and copy it.',
  'landing.connect.urlAbove': 'the server URL above',
  'landing.connect.url': 'the server URL',
  'landing.connect.idAbove': 'the client ID above',
  'landing.connect.id': 'the client ID',
  'landing.connect.tabs': 'AI client',
  'landing.connect.claude.title': 'Claude on the web, desktop and mobile',
  'landing.connect.claude.step1':
    'On claude.ai, open Settings → Connectors → Add custom connector. Name it {brand} and paste {url}.',
  'landing.connect.claude.step2':
    'Open Advanced settings, paste {id} and leave the client secret empty. Add it.',
  'landing.connect.claude.step3': 'Choose Connect and sign in with the same account you use here.',
  'landing.connect.claude.step4':
    'The connector then works in the Claude desktop and mobile apps too. In a chat, turn it on from the tools menu if it isn’t already.',
  'landing.connect.code.run':
    'Run this in a terminal, then run {mcp} in Claude Code, pick assistant and sign in. If assistant is already configured, {auth} signs it in.',
  'landing.connect.code.later':
    'Settings → Connect AI gives you the one command to run in a terminal. Then run {mcp} in Claude Code, pick assistant and sign in.',
  'landing.connect.chatgpt.step1':
    'ChatGPT needs a plan with developer mode (Plus, Pro, Business or Enterprise). Turn it on under Settings → Apps & Connectors → Advanced settings → Developer mode.',
  'landing.connect.chatgpt.step2':
    'Choose Create (or Add app), name it {brand}, paste {url} as the MCP server URL and pick OAuth as the authentication.',
  'landing.connect.chatgpt.step3':
    'In the OAuth settings, paste {id} and leave the client secret empty. Create it, sign in, and in a chat turn the app on from the + menu (Developer mode). If ChatGPT shows a redirect URI your sign-in is rejected with, that URI has to be registered by whoever runs this deployment.',
  'landing.connect.other.label': 'Other clients',
  'landing.connect.other.title': 'Any other MCP client',
  'landing.connect.other.body':
    'Add a remote (Streamable HTTP) server at {url}, with OAuth, using {id} and no secret. Loopback clients such as Claude Code use callback port 33418.',
  'landing.connect.approve.title': 'Approve the connection',
  'landing.connect.approve.body':
    'The first time an AI client uses your prompts, approve the connection under {path} after signing in. Claude asks you to sign in again about once a month; approve that new connection too. Revoke any connection you don’t recognise.',
  'landing.connect.approve.path': 'Settings → Claude connections',
  'landing.connect.can.title': 'What a connected AI can do',
  'landing.connect.can.search': 'Search',
  'landing.connect.can.read': 'Read',
  'landing.connect.can.create': 'Create',
  'landing.connect.can.update': 'Update',
  'landing.connect.cannot.delete': 'Delete anything',
  'landing.connect.cannot.share': 'Change sharing',
  'landing.connect.can.revoke': 'You can revoke a client at any time.',

  // What to ask
  'landing.ask.label': 'What to ask',
  'landing.ask.title': 'Ask in your own words.',
  'landing.ask.intro': 'Once connected, talk to your AI the way you’d ask a colleague.',
  'landing.ask.list': '“What prompts do I have?”',
  'landing.ask.run': '“Run my apply prompt” — or just “prompt apply”',
  'landing.ask.skill': '“Use my cover-letters skill for this job”',
  'landing.ask.save': '“Save this as a prompt called weekly review”',
  'landing.ask.today': '“Add this to today’s note”',
  'landing.ask.tasks': '“What tasks are open in Jobs?”',

  // FAQ
  'landing.faq.title': 'The short answers.',
  'landing.faq.intro': 'How to get going, and what to do when a sign-in is blocked.',
  'landing.faq.start.q': 'How do I get started?',
  'landing.faq.start.signIn':
    '{strong} — the same account on the web, your phone and any AI client you connect.',
  'landing.faq.start.library.strong': 'Create a library.',
  'landing.faq.start.library':
    '{strong} A library holds notes, prompts, skills and files; your first one is offered the name {brand}. Make more for different areas, and share one with other people when you want them in it.',
  'landing.faq.start.new.strong': 'Press + New',
  'landing.faq.start.new':
    '{strong} to create a note, a prompt, a skill, today’s note, a folder, or to upload files. The Home page brings pinned items, recent notes, prompts, skills and tasks together.',
  'landing.faq.diff.q': 'What’s the difference between a prompt and a skill?',
  'landing.faq.diff.promptWord': 'prompt',
  'landing.faq.diff.placeholders': '{{placeholders}}',
  'landing.faq.diff.prompt':
    'A {prompt} is a note in the Prompts folder, written once and reused. Write the parts that change as {ph} — the Prompts page (or Claude, when you connect it) asks for their values and fills them in. Files embedded in a prompt travel with it.',
  'landing.faq.diff.skillWord': 'skill',
  'landing.faq.diff.skill':
    'A {skill} is a folder in Skills holding a SKILL.md — Claude’s format, with a name and a description saying when to use it, followed by the instructions. Every other note and file in that folder is part of the skill. Download a skill for Claude (.zip) from its row when you want to use it outside {brand}.',
  'landing.faq.daily.q': 'What else can I do with notes, every day?',
  'landing.faq.daily.folders': 'Write in folders, search everything, or filter the tree by tag.',
  'landing.faq.daily.today': 'Today’s note and the Tasks view keep the day’s list in one place.',
  'landing.faq.daily.attach':
    'Attach files with drag and drop, or with a folder’s “Upload here…” menu.',
  'landing.faq.daily.trash':
    'Deleted things go to Trash; export a library (.zip) whenever you want a copy.',
  'landing.faq.blocked.q': 'Google says “Access blocked” or “invalid request”',
  'landing.faq.blocked.a':
    'The redirect URI isn’t registered for the client you used. Use exactly the server URL and client ID from Connect AI, and sign in with the same account as in {brand}.',
  'landing.faq.approve.q': 'My AI says to approve the connection',
  'landing.faq.approve.a':
    'The connection is waiting for you: open Settings → Claude connections and approve it. It happens the first time, and again when Claude asks you to sign in about once a month.',
  'landing.faq.delete.q': 'Can a connected AI delete my notes?',
  'landing.faq.delete.a':
    'No. It can search, read, create and update notes, prompts, skills, tasks and attachments, but it can’t delete anything or change who a library is shared with.',

  // Closing call to action
  'landing.cta.title': 'Your best prompts, one name away.',
  'landing.cta.body':
    'Make a library, save the prompt you keep retyping, and connect the AI you already use.',

  // The hero's prompt demo
  'landing.demo.title': 'Cover letter',
  'landing.demo.use': 'Use this prompt',
  'landing.demo.filled': '{filled} of {total} filled',
  'landing.demo.field.role': 'role',
  'landing.demo.field.company': 'company',
  'landing.demo.example.role': 'Solutions Architect',
  'landing.demo.example.company': 'Northwind',
  'landing.demo.example': 'e.g. {example}',
  'landing.demo.text':
    'Write a cover letter for the {role} role at {company}. Keep it under 250 words and follow {file}.',
  'landing.demo.copy': 'Copy prompt',
  'landing.demo.ask': 'or ask Claude: {q}',
  'landing.demo.askName': 'prompt cover letter',
  'landing.demo.caption':
    'Try it: type in the blanks. A real prompt works the same way in your library.',

  // Gate
  'landing.gate.loading': 'Opening your libraries…',
  'landing.gate.deleted': 'Your account was deleted.',
  'landing.gate.deletedNote':
    'The libraries you owned are being removed. Signing in again starts a new, empty account.',
  'landing.gate.signOut': 'Sign out',
  'landing.gate.offline': 'You’re offline, and this device has no copy of your notes yet.',
  'landing.gate.rejected':
    'Signed in, but the API still rejects the session (401). Sign out and try again.',
  'landing.account.deleteFailed': 'Couldn’t delete your account ({detail}).',

  // Public note page
  'landing.public.unavailableTitle': 'Page not available',
  'landing.public.missing': 'This page isn’t available',
  'landing.public.missingBody': 'The link may be mistyped, or the note is no longer published.',
  'landing.public.error': 'Couldn’t load this page',
  'landing.public.updated': 'Updated {date}',
  'landing.public.noteText': 'Note text: {title}',
  'landing.public.footer': 'Published with {brand}',
} satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'landing.signIn': 'Entrar',
  'landing.signIn.google': 'Entrar com Google',
  'landing.signIn.apple': 'Entrar com Apple',
  'landing.open': 'Abrir o {brand}',
  'landing.bar.open': 'Abrir',

  'landing.title': '{brand} — seus prompts, notas e skills, prontos para o Claude',
  'landing.skip': 'Pular para o conteúdo',
  'landing.brandTop': '{brand}, início da página',
  'landing.nav.label': 'Nesta página',
  'landing.nav.how': 'Como funciona',
  'landing.nav.features': 'O que tem',
  'landing.nav.connect': 'Conectar IA',
  'landing.nav.faq': 'Perguntas',
  'landing.footer.label': 'Rodapé',
  'landing.footer.text':
    'Seus prompts, prontos para preencher e mandar para o Claude, com seus arquivos e notas.',

  'landing.hero.pill': 'Funciona com Claude, ChatGPT e Claude Code',
  'landing.hero.title1': 'Escreva uma vez.',
  'landing.hero.title2': 'Chame pelo nome.',
  'landing.hero.lede':
    'O {brand} é uma biblioteca para os prompts, skills e notas que você usa toda hora. Deixe um {blank} em cada parte que muda, conecte o Claude, o ChatGPT ou o Claude Code uma única vez e peça qualquer prompt pelo nome.',
  'landing.hero.blankWord': '{{campo}}',
  'landing.hero.works':
    'Funciona com o Claude na web, no computador e no celular, com o Claude Code, o ChatGPT e qualquer cliente MCP. Use no navegador, instale como app ou use no Android.',
  'landing.strip.label': 'Funciona com',
  'landing.strip.lead': 'Conecte com',
  'landing.strip.anyClient': 'qualquer cliente MCP',

  'landing.how.title': 'Escreva uma vez. Conecte uma vez. Depois é só pedir.',
  'landing.how.intro': 'Três passos, e o segundo você só faz uma vez.',
  'landing.how.write.title': 'Escreva uma vez',
  'landing.how.write.body':
    'Salve um prompt na sua biblioteca e coloque entre chaves duplas cada parte que muda, como {example}. Anexe os arquivos de que ele precisa: eles vão junto.',
  'landing.how.write.example': '{{empresa}}',
  'landing.how.connect.title': 'Conecte sua IA',
  'landing.how.connect.body':
    'Adicione uma URL de servidor ao Claude, ao ChatGPT ou ao Claude Code e entre com a mesma conta. Não tem chave nem segredo para copiar.',
  'landing.how.run.title': 'Chame pelo nome',
  'landing.how.run.body':
    'Peça “prompt carta de apresentação”. Sua IA lê o prompt, pergunta o que vai em cada campo e põe a mão na massa, com seus arquivos e notas por perto.',

  'landing.features.title': 'Tudo de que um prompt precisa, junto dele, em qualquer dispositivo.',
  'landing.features.prompts.title': 'Prompts com campos',
  'landing.features.prompts.body':
    'Preencha os campos na página do prompt e copie, ou abra direto no Claude. Os arquivos incorporados ao prompt vão junto.',
  'landing.features.skills.title': 'Skills no formato do Claude',
  'landing.features.skills.body':
    'Uma skill é uma pasta dentro de Skills com um SKILL.md e seus arquivos. O Claude usa a skill quando o seu pedido combina com ela; baixe como .zip sempre que precisar dela em outro lugar.',
  'landing.features.notes.title': 'Notas que se conectam',
  'landing.features.notes.body':
    'Ligue notas com [[colchetes]], incorpore arquivos com ![[nome]], mantenha a nota do dia e veja todas as tarefas abertas numa lista só.',
  'landing.features.files.title': 'Os arquivos vão junto',
  'landing.features.files.body':
    'Arraste imagens, PDFs e documentos para uma nota ou prompt, ou envie para qualquer pasta.',
  'landing.features.offline.title': 'Funciona offline',
  'landing.features.offline.body':
    'Instale pelo navegador ou no Android. As notas que você já abriu continuam disponíveis offline e sincronizam quando a conexão volta.',
  'landing.features.shared.title': 'Bibliotecas compartilhadas',
  'landing.features.shared.body':
    'Convide pessoas para uma biblioteca ou publique uma nota como um link que qualquer um pode ler.',
  'landing.features.safe.title': 'Conexão segura',
  'landing.features.safe.body':
    'Uma IA conectada pode buscar, ler, criar e atualizar. Ela não pode excluir nada nem mudar com quem uma biblioteca é compartilhada, e você pode revogar o acesso quando quiser.',
  'landing.features.export.title': 'Seus dados vão com você',
  'landing.features.export.body':
    'Exporte uma biblioteca como .zip quando quiser. O que você exclui passa antes pela lixeira.',

  'landing.connect.title': 'Conecte uma vez. Todas as bibliotecas vão junto.',
  'landing.connect.intro':
    'Conecte uma vez e sua IA passa a usar todas as bibliotecas de que você participa.',
  'landing.connect.serverUrl': 'URL do servidor',
  'landing.connect.clientId': 'ID do cliente',
  'landing.connect.copyUrl': 'Copiar a URL do servidor',
  'landing.connect.copyClientId': 'Copiar o ID do cliente',
  'landing.connect.copyCommand': 'Copiar o comando do Claude Code',
  'landing.connect.publicId':
    'O ID do cliente é público — não há nenhum segredo do cliente (client secret) para informar nos passos abaixo.',
  'landing.connect.afterSignIn':
    'Entre e abra {settings} — lá estão a URL do servidor, o ID do cliente e os comandos exatos desta instalação para o Claude na web, no computador e no celular, o Claude Code, o ChatGPT e outros clientes MCP.',
  'landing.connect.settingsPath': 'Configurações → Conectar IA',
  'landing.connect.copyFailed': 'Não foi possível copiar. Selecione o texto e copie.',
  'landing.connect.urlAbove': 'URL do servidor acima',
  'landing.connect.url': 'URL do servidor',
  'landing.connect.idAbove': 'ID do cliente acima',
  'landing.connect.id': 'ID do cliente',
  'landing.connect.tabs': 'Cliente de IA',
  'landing.connect.claude.title': 'Claude na web, no computador e no celular',
  'landing.connect.claude.step1':
    'No claude.ai, abra Settings → Connectors → Add custom connector. Dê o nome {brand} e cole a {url}.',
  'landing.connect.claude.step2':
    'Abra Advanced settings, cole o {id} e deixe o client secret em branco. Adicione.',
  'landing.connect.claude.step3': 'Escolha Connect e entre com a mesma conta que você usa aqui.',
  'landing.connect.claude.step4':
    'Pronto: o conector também funciona nos apps do Claude para computador e celular. Numa conversa, ative-o no menu de ferramentas se ainda não estiver ativo.',
  'landing.connect.code.run':
    'Rode isto num terminal e depois rode {mcp} no Claude Code, escolha assistant e entre. Se o assistant já estiver configurado, {auth} faz o login.',
  'landing.connect.code.later':
    'Em Configurações → Conectar IA está o comando para rodar num terminal. Depois rode {mcp} no Claude Code, escolha assistant e entre.',
  'landing.connect.chatgpt.step1':
    'O ChatGPT precisa de um plano com modo de desenvolvedor (Plus, Pro, Business ou Enterprise). Ative em Settings → Apps & Connectors → Advanced settings → Developer mode.',
  'landing.connect.chatgpt.step2':
    'Escolha Create (ou Add app), dê o nome {brand}, cole a {url} como URL do servidor MCP e escolha OAuth como autenticação.',
  'landing.connect.chatgpt.step3':
    'Nas configurações de OAuth, cole o {id} e deixe o client secret em branco. Crie, entre e, numa conversa, ative o app pelo menu + (Developer mode). Se o ChatGPT recusar o login mostrando uma redirect URI, quem administra esta instalação precisa registrar essa URI.',
  'landing.connect.other.label': 'Outros clientes',
  'landing.connect.other.title': 'Qualquer outro cliente MCP',
  'landing.connect.other.body':
    'Adicione um servidor remoto (Streamable HTTP) na {url}, com OAuth, usando o {id} e nenhum segredo. Clientes de loopback, como o Claude Code, usam a porta de callback 33418.',
  'landing.connect.approve.title': 'Aprove a conexão',
  'landing.connect.approve.body':
    'Na primeira vez que um cliente de IA usar seus prompts, entre e aprove a conexão em {path}. Mais ou menos uma vez por mês o Claude pede para você entrar de novo; aprove essa nova conexão também. Revogue qualquer conexão que você não reconheça.',
  'landing.connect.approve.path': 'Configurações → Conexões do Claude',
  'landing.connect.can.title': 'O que uma IA conectada pode fazer',
  'landing.connect.can.search': 'Buscar',
  'landing.connect.can.read': 'Ler',
  'landing.connect.can.create': 'Criar',
  'landing.connect.can.update': 'Atualizar',
  'landing.connect.cannot.delete': 'Excluir qualquer coisa',
  'landing.connect.cannot.share': 'Mudar o compartilhamento',
  'landing.connect.can.revoke': 'Você pode revogar um cliente quando quiser.',

  'landing.ask.label': 'O que pedir',
  'landing.ask.title': 'Peça do seu jeito.',
  'landing.ask.intro': 'Depois de conectar, fale com sua IA como você falaria com um colega.',
  'landing.ask.list': '“Quais prompts eu tenho?”',
  'landing.ask.run': '“Roda o meu prompt apply” — ou só “prompt apply”',
  'landing.ask.skill': '“Usa minha skill cover-letters para esta vaga”',
  'landing.ask.save': '“Salva isso como um prompt chamado revisão semanal”',
  'landing.ask.today': '“Adiciona isso na nota de hoje”',
  'landing.ask.tasks': '“Quais tarefas estão abertas em Vagas?”',

  'landing.faq.title': 'Respostas rápidas.',
  'landing.faq.intro': 'Como começar e o que fazer quando um login é bloqueado.',
  'landing.faq.start.q': 'Como eu começo?',
  'landing.faq.start.signIn':
    '{strong} — com a mesma conta na web, no celular e em qualquer cliente de IA que você conectar.',
  'landing.faq.start.library.strong': 'Crie uma biblioteca.',
  'landing.faq.start.library':
    '{strong} Uma biblioteca guarda notas, prompts, skills e arquivos; para a primeira, sugerimos o nome {brand}. Crie outras para áreas diferentes e compartilhe uma com outras pessoas quando quiser que elas participem.',
  'landing.faq.start.new.strong': 'Clique em + Novo',
  'landing.faq.start.new':
    '{strong} para criar uma nota, um prompt, uma skill, a nota do dia, uma pasta ou para enviar arquivos. A página Início reúne itens fixados, notas recentes, prompts, skills e tarefas.',
  'landing.faq.diff.q': 'Qual a diferença entre um prompt e uma skill?',
  'landing.faq.diff.promptWord': 'prompt',
  'landing.faq.diff.placeholders': '{{campos}}',
  'landing.faq.diff.prompt':
    'Um {prompt} é uma nota na pasta Prompts, escrita uma vez e reutilizada. Escreva as partes que mudam como {ph} — a página Prompts (ou o Claude, quando você conecta) pergunta os valores e preenche para você. Os arquivos incorporados ao prompt vão junto.',
  'landing.faq.diff.skillWord': 'skill',
  'landing.faq.diff.skill':
    'Uma {skill} é uma pasta dentro de Skills com um SKILL.md — o formato do Claude, com um nome e uma descrição dizendo quando usá-la, seguidos das instruções. Todas as outras notas e arquivos dessa pasta fazem parte da skill. Baixe uma skill para o Claude (.zip) na linha dela quando quiser usá-la fora do {brand}.',
  'landing.faq.daily.q': 'O que mais dá para fazer com as notas no dia a dia?',
  'landing.faq.daily.folders': 'Escreva em pastas, busque em tudo ou filtre a árvore por tag.',
  'landing.faq.daily.today': 'A nota do dia e a tela Tarefas deixam a lista do dia num só lugar.',
  'landing.faq.daily.attach':
    'Anexe arquivos arrastando e soltando, ou pelo menu “Enviar aqui…” de uma pasta.',
  'landing.faq.daily.trash':
    'O que você exclui vai para a lixeira; exporte uma biblioteca (.zip) sempre que quiser uma cópia.',
  'landing.faq.blocked.q': 'O Google diz “Acesso bloqueado” ou “invalid request”',
  'landing.faq.blocked.a':
    'A redirect URI não está registrada para o cliente que você usou. Use exatamente a URL do servidor e o ID do cliente que aparecem em Conectar IA e entre com a mesma conta do {brand}.',
  'landing.faq.approve.q': 'Minha IA pede para aprovar a conexão',
  'landing.faq.approve.a':
    'A conexão está esperando por você: abra Configurações → Conexões do Claude e aprove. Isso acontece na primeira vez e de novo quando o Claude pede para você entrar, mais ou menos uma vez por mês.',
  'landing.faq.delete.q': 'Uma IA conectada pode excluir minhas notas?',
  'landing.faq.delete.a':
    'Não. Ela pode buscar, ler, criar e atualizar notas, prompts, skills, tarefas e anexos, mas não pode excluir nada nem mudar com quem uma biblioteca é compartilhada.',

  'landing.cta.title': 'Seus melhores prompts, a um nome de distância.',
  'landing.cta.body':
    'Crie uma biblioteca, salve aquele prompt que você vive redigitando e conecte a IA que você já usa.',

  'landing.demo.title': 'Carta de apresentação',
  'landing.demo.use': 'Usar este prompt',
  'landing.demo.filled': '{filled} de {total} preenchidos',
  'landing.demo.field.role': 'cargo',
  'landing.demo.field.company': 'empresa',
  'landing.demo.example.role': 'Arquiteta de Soluções',
  'landing.demo.example.company': 'Northwind',
  'landing.demo.example': 'ex.: {example}',
  'landing.demo.text':
    'Escreva uma carta de apresentação para a vaga de {role} na {company}. Use no máximo 250 palavras e siga o {file}.',
  'landing.demo.copy': 'Copiar prompt',
  'landing.demo.ask': 'ou peça ao Claude: {q}',
  'landing.demo.askName': 'prompt carta de apresentação',
  'landing.demo.caption':
    'Experimente: preencha os campos. Um prompt de verdade funciona do mesmo jeito na sua biblioteca.',

  'landing.gate.loading': 'Abrindo suas bibliotecas…',
  'landing.gate.deleted': 'Sua conta foi excluída.',
  'landing.gate.deletedNote':
    'As bibliotecas das quais você era dono estão sendo removidas. Entrar de novo cria uma conta nova e vazia.',
  'landing.gate.signOut': 'Sair',
  'landing.gate.offline':
    'Você está offline e este dispositivo ainda não tem uma cópia das suas notas.',
  'landing.gate.rejected':
    'Você entrou, mas a API ainda recusa a sessão (401). Saia e tente de novo.',
  'landing.account.deleteFailed': 'Não foi possível excluir sua conta ({detail}).',

  'landing.public.unavailableTitle': 'Página indisponível',
  'landing.public.missing': 'Esta página não está disponível',
  'landing.public.missingBody': 'O link pode estar errado, ou a nota não está mais publicada.',
  'landing.public.error': 'Não foi possível carregar esta página',
  'landing.public.updated': 'Atualizada em {date}',
  'landing.public.noteText': 'Texto da nota: {title}',
  'landing.public.footer': 'Publicado com o {brand}',
};
