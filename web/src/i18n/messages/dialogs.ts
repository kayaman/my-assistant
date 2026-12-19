/** Strings for the dialogs area; keys start with "dialogs.". */
export const en = {
  // Settings
  'dialogs.settings.title': 'Settings',
  'dialogs.settings.tab.general': 'General',
  'dialogs.settings.tab.connect': 'Connect AI',
  'dialogs.settings.library.heading': '“{name}” library',
  'dialogs.settings.library.hint': 'These apply to everyone in this library.',
  'dialogs.settings.library.dailyFolder': 'Daily notes folder',
  'dialogs.settings.library.root': 'Library root',
  'dialogs.settings.library.dailyName': 'Daily note name',
  'dialogs.settings.library.formatHint':
    'YYYY year, MM month, DD day, dddd weekday; text in [brackets] is kept as is. Today’s note: {preview}',
  'dialogs.settings.library.templatesFolder': 'Templates folder',
  'dialogs.settings.library.dailyTemplate': 'Daily note template',
  'dialogs.settings.library.noTemplate': 'No template',
  'dialogs.settings.library.missing': '{path} (missing)',
  'dialogs.settings.library.templatesHint': 'Templates can use {a}, {b}, {c} and {d}.',
  'dialogs.settings.library.needFormat': 'Enter a date format, like YYYY-MM-DD.',
  'dialogs.settings.library.saved': 'Saved.',
  'dialogs.settings.library.save': 'Save library settings',

  // Connect AI
  'dialogs.connect.heading': 'Connect Claude',
  'dialogs.connect.intro':
    'Connect an AI assistant to this app once, and it can use every library you belong to: run your saved prompts, follow your skills, and search, read, create and update notes, tasks and attachments. It can’t delete anything or change who a library is shared with.',
  'dialogs.connect.serverUrl': 'Server URL',
  'dialogs.connect.clientId': 'Client ID',
  'dialogs.connect.copyUrl': 'Copy server URL',
  'dialogs.connect.copyClientId': 'Copy client ID',
  'dialogs.connect.copyCommand': 'Copy Claude Code command',
  'dialogs.connect.web.heading': 'Claude on the web, desktop and mobile',
  'dialogs.connect.web.1':
    'On claude.ai, open Settings → Connectors → Add custom connector. Name it My Assistant and paste the server URL.',
  'dialogs.connect.web.2':
    'Open Advanced settings, paste the client ID and leave the client secret empty. Add it.',
  'dialogs.connect.web.3': 'Choose Connect and sign in with the same account you use here.',
  'dialogs.connect.web.4':
    'The connector then works in the Claude desktop and mobile apps too. In a chat, turn it on from the tools menu if it isn’t already.',
  'dialogs.connect.code.hint':
    'Run this in a terminal, then run {mcp} in Claude Code, pick assistant and sign in.',
  'dialogs.connect.gpt.1':
    'ChatGPT needs a plan with developer mode (Plus, Pro, Business or Enterprise). Turn it on under Settings → Apps & Connectors → Advanced settings → Developer mode.',
  'dialogs.connect.gpt.2':
    'Choose Create (or Add app), name it My Assistant, paste the server URL as the MCP server URL and pick OAuth as the authentication.',
  'dialogs.connect.gpt.3':
    'In the OAuth settings, paste the client ID and leave the client secret empty. ChatGPT shows the redirect URI it will use: the server must accept it, so send it to whoever runs this app if signing in fails with a redirect error.',
  'dialogs.connect.gpt.4':
    'Create it, sign in, and in a chat turn the app on from the + menu (Developer mode).',
  'dialogs.connect.approve.heading': 'Approve the connection',
  'dialogs.connect.approve.hint':
    'The first time Claude uses your prompts, approve the connection under Claude connections below. Claude asks you to sign in again about once a month; approve that new connection too. ChatGPT connections show up in the same list.',
  'dialogs.connect.ask.heading': 'What to ask',
  'dialogs.connect.ask.1': '“What prompts do I have?”',
  'dialogs.connect.ask.2': '“Run my apply prompt” or just “prompt apply”',
  'dialogs.connect.ask.3': '“Use my cover-letters skill for this job”',
  'dialogs.connect.ask.4': '“Save this as a prompt called weekly review”',
  'dialogs.connect.ask.5': '“Add this to today’s note” · “What tasks are open in Jobs?”',
  'dialogs.connect.copyFailed': 'Couldn’t copy. Select the text and copy it.',
  'dialogs.connect.justNow': 'just now',
  'dialogs.connect.minutesAgo.one': '{n} minute ago',
  'dialogs.connect.minutesAgo.other': '{n} minutes ago',
  'dialogs.connect.hoursAgo.one': '{n} hour ago',
  'dialogs.connect.hoursAgo.other': '{n} hours ago',
  'dialogs.connect.daysAgo.one': '{n} day ago',
  'dialogs.connect.daysAgo.other': '{n} days ago',
  'dialogs.connect.err.expired':
    'This request expired. Use Claude again to make a new one, then approve it.',
  'dialogs.connect.err.state': 'This connection changed meanwhile. The list is updated.',
  'dialogs.connect.err.notFound': 'This connection no longer exists.',
  'dialogs.connect.err.other': 'Couldn’t update the connection. Try again.',
  'dialogs.connect.err.load': 'Couldn’t load the Claude connections. Try Refresh.',
  'dialogs.connect.state.pending': 'Waiting for approval',
  'dialogs.connect.state.revoked': 'Revoked',
  'dialogs.connect.state.approved': 'Approved',
  'dialogs.connect.requested': 'Requested {when}',
  'dialogs.connect.revokedWhen': 'Revoked {when}',
  'dialogs.connect.approvedWhen': 'Approved {when}',
  'dialogs.connect.lastUsed': '{approved} · Last used {when}',
  'dialogs.connect.list.heading': 'Claude connections',
  'dialogs.connect.list.refreshAria': 'Refresh Claude connections',
  'dialogs.connect.list.refresh': 'Refresh',
  'dialogs.connect.list.hint':
    'Approve a connection only if you just connected Claude yourself. Revoke any you don’t recognise.',
  'dialogs.connect.list.empty': 'No Claude connections yet.',
  'dialogs.connect.what.requested': 'connection requested {when}',
  'dialogs.connect.what.approved': 'connection approved {when}',
  'dialogs.connect.approveAria': 'Approve {what}',
  'dialogs.connect.revokeAria': 'Revoke {what}',
  'dialogs.connect.approve': 'Approve',
  'dialogs.connect.revoke': 'Revoke',

  // Delete account
  'dialogs.deleteAccount.title': 'Delete account',
  'dialogs.deleteAccount.mismatch': 'That doesn’t match the email on your account.',
  'dialogs.deleteAccount.intro':
    'This permanently deletes your account, {email}, and signs you out on every device. It can’t be undone.',
  'dialogs.deleteAccount.owned':
    'These libraries you own will be deleted for everyone who has access, with all their notes, history and files:',
  'dialogs.deleteAccount.noneOwned': 'You don’t own any libraries, so none will be deleted.',
  'dialogs.deleteAccount.left':
    'You’ll be removed from these shared libraries; they stay with their owners:',
  'dialogs.deleteAccount.confirm': 'To confirm, type your email, {email}',
  'dialogs.deleteAccount.deleting': 'Deleting…',

  // Move to folder
  'dialogs.move.title': 'Move “{name}”',
  'dialogs.move.folder': 'Folder',
  'dialogs.move.hint.note': 'Links to it by name keep working.',
  'dialogs.move.hint.file':
    'Embeds by name keep finding the file, unless a file of the same name sits closer to the note.',
  'dialogs.move.hint.folder':
    'Its notes, subfolders and attachments move with it. Links by name keep working.',

  // Publish
  'dialogs.publish.intro':
    'Anyone with the link will be able to read “{title}”, without signing in. Links to other notes show as plain text. Search engines are asked not to index it.',
  'dialogs.publish.publish': 'Publish',
  'dialogs.publish.published':
    '“{title}” is published. Anyone with this link can read its current text.',
  'dialogs.publish.link': 'Public link',
  'dialogs.publish.stop': 'Stop publishing',
  'dialogs.publish.copied': 'Link copied.',
  'dialogs.publish.copyFailed': 'Couldn’t copy. Select the link and copy it.',
  'dialogs.publish.copyLink': 'Copy link',
  'dialogs.publish.titlePublished': 'Published to the web',
  'dialogs.publish.titlePublish': 'Publish to the web',

  // Export / import
  'dialogs.export.titleFolder': 'Download “{folder}”',
  'dialogs.export.titleVault': 'Export “{name}”',
  'dialogs.export.introFolder':
    'A .zip with the notes in this folder and its subfolders as Markdown files, and the files they embed under attachments/. The download link works for a day.',
  'dialogs.export.introVault':
    'A .zip with every note as a Markdown file in its folder, and the attachments under attachments/. The download link works for a day.',
  'dialogs.export.ready': 'Your export is ready.',
  'dialogs.export.packing': 'Packing your notes…',
  'dialogs.export.starting': 'Starting the export…',
  'dialogs.export.download': 'Download .zip',
  'dialogs.import.title': 'Import into “{name}”',
  'dialogs.import.intro':
    'Import a .zip of Markdown files, such as an Obsidian vault. Notes keep their folders; a note whose path is taken is imported as “name (imported)”. Other files become attachments.',
  'dialogs.import.file': 'Zip file',
  'dialogs.import.uploading': 'Uploading {name}…',
  'dialogs.import.progress': 'Upload progress',
  'dialogs.import.importing': 'Importing {name}…',
  'dialogs.import.finished': 'The import finished.',
  'dialogs.import.hide': 'Hide',
  'dialogs.import.another': 'Try another file',
  'dialogs.transfer.notZip': 'Choose a .zip file, like an Obsidian vault export.',
  'dialogs.transfer.empty': 'That file is empty.',
  'dialogs.transfer.tooBig': 'That file is {size}. Imports can be up to {max}.',
  'dialogs.transfer.notes.one': '{n} note',
  'dialogs.transfer.notes.other': '{n} notes',
  'dialogs.transfer.attachments.one': '{n} attachment',
  'dialogs.transfer.attachments.other': '{n} attachments',
  'dialogs.transfer.imported': 'Imported {notes} and {files}.',
  'dialogs.transfer.skipped.one': '{n} file was skipped.',
  'dialogs.transfer.skipped.other': '{n} files were skipped.',
  'dialogs.transfer.renamed.one': '{n} was renamed to avoid a clash.',
  'dialogs.transfer.renamed.other': '{n} were renamed to avoid a clash.',
  'dialogs.transfer.badArchive': 'That file isn’t a zip archive we can read.',
  'dialogs.transfer.archiveTooLarge': 'That archive is too large to import.',
  'dialogs.transfer.jobFailed': 'The job failed. Try again later.',
  'dialogs.transfer.jobFailedCode': 'The job failed ({code}). Try again later.',
  'dialogs.transfer.exportRunning':
    'An export of this library is already in progress. Try again in a few minutes.',
  'dialogs.transfer.importRunning':
    'An import into this library is already in progress. Try again in a few minutes.',
  'dialogs.transfer.exportFailed': 'Couldn’t export. {reason}',
  'dialogs.transfer.importFailed': 'Couldn’t import. {reason}',

  // Failed folders
  'dialogs.failedFolders.title': 'Folder changes that couldn’t sync',
  'dialogs.failedFolders.intro':
    'The server refused these. Discard them; the folders then show as the server has them.',
  'dialogs.failedFolders.mkdir': 'New folder',
  'dialogs.failedFolders.rmdir': 'Delete folder',
  'dialogs.failedFolders.discard': 'Discard',

  // Install on iOS
  'dialogs.installIos.title': 'Install {brand} on this device',
  'dialogs.installIos.1': 'Tap {share} in Safari’s toolbar (the square with an arrow pointing up).',
  'dialogs.installIos.share': 'Share',
  'dialogs.installIos.2': 'Scroll down and tap {add}.',
  'dialogs.installIos.addHome': 'Add to Home Screen',
  'dialogs.installIos.3':
    'Tap {add}. {brand} then opens from its icon, full screen, and works offline.',
  'dialogs.installIos.add': 'Add',

  // Share target
  'dialogs.shareTarget.heading': 'Save to {brand}',
  'dialogs.shareTarget.error': 'Couldn’t receive what was shared. Try sharing it again.',
  'dialogs.shareTarget.backToNotes': 'Back to notes',
  'dialogs.shareTarget.noEditable':
    'You need a library you can edit to save this. Create one, or ask to be made an editor.',
  'dialogs.shareTarget.needTitle': 'Enter a title.',
  'dialogs.shareTarget.library': 'Library',
  'dialogs.shareTarget.title': 'Title',
  'dialogs.shareTarget.savedAs': 'Saved as {path}',
  'dialogs.shareTarget.preview': 'What will be saved',
  'dialogs.shareTarget.loading': 'Loading the shared files…',
  'dialogs.shareTarget.tooBig': 'Too big to attach ({size}); left out',
  'dialogs.shareTarget.nothing': 'Nothing was shared.',
  'dialogs.shareTarget.save': 'Save note',

  // Prompt library
  'dialogs.prompts.heading': 'Prompts',
  'dialogs.prompts.filter': 'Filter prompts',
  'dialogs.prompts.filterPlaceholder': 'Filter prompts…',
  'dialogs.prompts.new': 'New prompt',
  'dialogs.prompts.count.one': '{n} prompt',
  'dialogs.prompts.count.other': '{n} prompts',
  'dialogs.prompts.intro':
    '{count} in {library}. Open one to fill it in and send it to Claude, or ask Claude to run it by name.',
  'dialogs.prompts.first': ' Claude sees the first {n}.',
  'dialogs.prompts.loadFailed': 'Couldn’t load the prompts. {error}',
  'dialogs.prompts.emptyEditor': 'Write your first prompt',
  'dialogs.prompts.emptyViewer': 'No prompts here yet',
  'dialogs.prompts.emptyText':
    'A prompt is something you ask Claude again and again. Words in double braces, like {code}, become fields you fill in each time; files you drop in travel with it.',
  'dialogs.prompts.goToNote': 'Go to a note',
  'dialogs.prompts.example': 'For example',
  'dialogs.prompts.exampleTitle': 'Explain simply',
  'dialogs.prompts.exampleText':
    'Explain {topic} to me as if I’m new to it, in under 200 words, with one everyday example.',
  'dialogs.prompts.notes.one': '{n} note in this library.',
  'dialogs.prompts.notes.other': '{n} notes in this library.',
  'dialogs.prompts.noMatch': 'No prompt matches “{query}”.',
  'dialogs.prompts.notOnDevice': 'Not on this device yet.',
  'dialogs.prompts.files.one': '{n} file',
  'dialogs.prompts.files.other': '{n} files',

  // Prompt panel
  'dialogs.promptPanel.attachedFile': '(attached file: {name})',
  'dialogs.promptPanel.attachHint.one': ' Attach its file yourself.',
  'dialogs.promptPanel.attachHint.other': ' Attach its {n} files yourself.',
  'dialogs.promptPanel.cantCopy': 'This browser can’t copy. Select the text in the note instead.',
  'dialogs.promptPanel.copyFailed': 'Couldn’t copy the prompt.',
  'dialogs.promptPanel.copied': 'Prompt copied.{hint}',
  'dialogs.promptPanel.tooLong':
    'Too long to open directly: prompt copied, paste it in Claude.{hint}',
  'dialogs.promptPanel.opened': 'Opened in Claude.{hint}',
  'dialogs.promptPanel.noFileShare': 'This device can’t share files: sharing the text only.{hint}',
  'dialogs.promptPanel.filesReady': 'Files are ready.',
  'dialogs.promptPanel.share': 'Share',
  'dialogs.promptPanel.shareFailed': 'Couldn’t share the prompt.',
  'dialogs.promptPanel.filled': '{filled} of {total} filled',
  'dialogs.promptPanel.noFields': 'no fields',
  'dialogs.promptPanel.use': 'Use this prompt',
  'dialogs.promptPanel.emptyHint': 'Empty fields stay as {code} in the prompt.',
  'dialogs.promptPanel.attached': 'Attached files',
  'dialogs.promptPanel.notInLibrary': ' (not in this library)',
  'dialogs.promptPanel.copy': 'Copy prompt',
  'dialogs.promptPanel.open': 'Open in Claude',
  'dialogs.promptPanel.preparing': 'Preparing…',
  'dialogs.promptPanel.shareMenu': 'Share…',

  // Skill library
  'dialogs.skills.heading': 'Skills',
  'dialogs.skills.filter': 'Filter skills',
  'dialogs.skills.filterPlaceholder': 'Filter skills…',
  'dialogs.skills.new': 'New skill',
  'dialogs.skills.count.one': '{n} skill',
  'dialogs.skills.count.other': '{n} skills',
  'dialogs.skills.intro':
    '{count} in {library}. Claude uses one when your request matches its description; download one to upload it to Claude.',
  'dialogs.skills.loadFailed': 'Couldn’t load the skills. {error}',
  'dialogs.skills.emptyEditor': 'Make your first skill',
  'dialogs.skills.emptyViewer': 'No skills here yet',
  'dialogs.skills.emptyText':
    'A skill teaches Claude one kind of task: a {file} with a name, a description of when to use it, and the steps. Notes and files in its folder come with it. Claude finds it through the connector, or download it and upload it to Claude.',
  'dialogs.skills.noMatch': 'No skill matches “{query}”.',
  'dialogs.skills.needsFixing': 'Needs fixing',
  'dialogs.skills.downloadAria': 'Download {name} for Claude (.zip)',
  'dialogs.skills.download': 'Download for Claude (.zip)',

  // Sharing
  'dialogs.sharing.role.owner': 'Owner',
  'dialogs.sharing.role.editor': 'Editor',
  'dialogs.sharing.role.viewer': 'Viewer',
  'dialogs.sharing.roleWord.owner': 'owner',
  'dialogs.sharing.roleWord.editor': 'editor',
  'dialogs.sharing.roleWord.viewer': 'viewer',
  'dialogs.sharing.err.alreadyMember':
    'That person already has access to this library or has a pending invite.',
  'dialogs.sharing.err.ownerImmutable': 'The library owner’s access can’t be changed or removed.',
  'dialogs.sharing.err.invalidEmail': 'That doesn’t look like an email address.',
  'dialogs.sharing.err.memberNotFound':
    'That person no longer has access. The list has been refreshed.',
  'dialogs.sharing.err.busy': 'The library is busy right now. Please try again.',
  'dialogs.sharing.err.forbidden': 'Only the library owner can manage who has access.',
  'dialogs.sharing.err.other': 'Something went wrong ({code}). Please try again.',
  'dialogs.sharing.badgeTitle': 'Shared library · you’re {role}',
  'dialogs.sharing.badgeSr': 'Shared library, your role:',
  'dialogs.sharing.title': 'Share “{name}”',
  'dialogs.sharing.youreEditor':
    'You’re an editor here. Only the owner can invite people or change access.',
  'dialogs.sharing.youreViewer':
    'You’re a viewer here. Only the owner can invite people or change access.',
  'dialogs.sharing.people': 'People with access',
  'dialogs.sharing.loadFailed': 'Couldn’t load the members. {error}',
  'dialogs.sharing.members': 'Members',
  'dialogs.sharing.you': ' (you)',
  'dialogs.sharing.notSignedIn': 'Hasn’t signed in yet',
  'dialogs.sharing.invited': 'Invited',
  'dialogs.sharing.roleFor': 'Role for {name}',
  'dialogs.sharing.removeAria': 'Remove {name}',
  'dialogs.sharing.remove': 'Remove',
  'dialogs.sharing.leave': 'Leave library',
  'dialogs.sharing.cancelInviteTitle': 'Cancel invite?',
  'dialogs.sharing.removeTitle': 'Remove access?',
  'dialogs.sharing.cancelInviteText': '{email} won’t get access to “{name}” when they sign in.',
  'dialogs.sharing.removeText': '{who} will lose access to “{name}”.',
  'dialogs.sharing.cancelInvite': 'Cancel invite',
  'dialogs.sharing.leaveTitle': 'Leave library?',
  'dialogs.sharing.leaveText':
    'You’ll lose access to “{name}”. To come back, the owner has to invite you again.',
  'dialogs.sharing.needEmail': 'Enter an email address first.',
  'dialogs.sharing.inviteByEmail': 'Invite by email',
  'dialogs.sharing.role': 'Role',
  'dialogs.sharing.invite': 'Invite',
  'dialogs.sharing.doneInvited':
    'They’ll get access the first time they sign in with Google using {email}.',
  'dialogs.sharing.doneEditor': '{who} can now open this library as an editor.',
  'dialogs.sharing.doneViewer': '{who} can now open this library as a viewer.',

  // Note downloads
  'dialogs.download.fetchFailed': 'Couldn’t fetch “{name}” ({status}).',
  'dialogs.download.printFailed': 'Couldn’t prepare the page to print.',
  'dialogs.download.attachment': 'Attachment: ',
  'dialogs.download.heading': 'Download',
  'dialogs.download.markdown': 'Markdown (.md)',
  'dialogs.download.zip': 'Markdown with attachments (.zip)',
  'dialogs.download.pdf': 'PDF…',
} satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  // Settings
  'dialogs.settings.title': 'Configurações',
  'dialogs.settings.tab.general': 'Geral',
  'dialogs.settings.tab.connect': 'Conectar IA',
  'dialogs.settings.library.heading': 'Biblioteca “{name}”',
  'dialogs.settings.library.hint': 'Valem para todos nesta biblioteca.',
  'dialogs.settings.library.dailyFolder': 'Pasta das notas diárias',
  'dialogs.settings.library.root': 'Raiz da biblioteca',
  'dialogs.settings.library.dailyName': 'Nome da nota diária',
  'dialogs.settings.library.formatHint':
    'YYYY ano, MM mês, DD dia, dddd dia da semana; texto entre [colchetes] fica como está. Nota de hoje: {preview}',
  'dialogs.settings.library.templatesFolder': 'Pasta de modelos',
  'dialogs.settings.library.dailyTemplate': 'Modelo da nota diária',
  'dialogs.settings.library.noTemplate': 'Sem modelo',
  'dialogs.settings.library.missing': '{path} (não encontrado)',
  'dialogs.settings.library.templatesHint': 'Os modelos podem usar {a}, {b}, {c} e {d}.',
  'dialogs.settings.library.needFormat': 'Digite um formato de data, como YYYY-MM-DD.',
  'dialogs.settings.library.saved': 'Salvo.',
  'dialogs.settings.library.save': 'Salvar configurações da biblioteca',

  // Connect AI
  'dialogs.connect.heading': 'Conectar o Claude',
  'dialogs.connect.intro':
    'Conecte um assistente de IA a este app uma vez e ele pode usar todas as bibliotecas de que você participa: rodar seus prompts salvos, seguir suas skills e buscar, ler, criar e atualizar notas, tarefas e anexos. Ele não pode excluir nada nem mudar com quem uma biblioteca é compartilhada.',
  'dialogs.connect.serverUrl': 'URL do servidor',
  'dialogs.connect.clientId': 'ID do cliente',
  'dialogs.connect.copyUrl': 'Copiar URL do servidor',
  'dialogs.connect.copyClientId': 'Copiar ID do cliente',
  'dialogs.connect.copyCommand': 'Copiar comando do Claude Code',
  'dialogs.connect.web.heading': 'Claude na web, no desktop e no celular',
  'dialogs.connect.web.1':
    'No claude.ai, abra Settings → Connectors → Add custom connector. Dê o nome My Assistant e cole a URL do servidor.',
  'dialogs.connect.web.2':
    'Abra as Configurações avançadas, cole o ID do cliente e deixe o segredo do cliente vazio. Adicione.',
  'dialogs.connect.web.3': 'Escolha Conectar e entre com a mesma conta que você usa aqui.',
  'dialogs.connect.web.4':
    'O conector passa a funcionar também nos apps do Claude para desktop e celular. Numa conversa, ative-o no menu de ferramentas se ainda não estiver ativo.',
  'dialogs.connect.code.hint':
    'Rode isto num terminal, depois rode {mcp} no Claude Code, escolha assistant e entre.',
  'dialogs.connect.gpt.1':
    'O ChatGPT precisa de um plano com modo de desenvolvedor (Plus, Pro, Business ou Enterprise). Ative em Settings → Apps & Connectors → Advanced settings → Developer mode.',
  'dialogs.connect.gpt.2':
    'Escolha Criar (ou Adicionar app), dê o nome My Assistant, cole a URL do servidor como URL do servidor MCP e escolha OAuth como autenticação.',
  'dialogs.connect.gpt.3':
    'Nas configurações de OAuth, cole o ID do cliente e deixe o segredo do cliente vazio. O ChatGPT mostra a URI de redirecionamento que vai usar: o servidor precisa aceitá-la, então envie-a para quem administra este app se o login falhar com um erro de redirecionamento.',
  'dialogs.connect.gpt.4': 'Crie, entre e, numa conversa, ative o app no menu + (Developer mode).',
  'dialogs.connect.approve.heading': 'Aprove a conexão',
  'dialogs.connect.approve.hint':
    'Na primeira vez que o Claude usar seus prompts, aprove a conexão em Conexões do Claude, logo abaixo. O Claude pede para você entrar de novo mais ou menos uma vez por mês; aprove essa nova conexão também. As conexões do ChatGPT aparecem na mesma lista.',
  'dialogs.connect.ask.heading': 'O que pedir',
  'dialogs.connect.ask.1': '“Quais prompts eu tenho?”',
  'dialogs.connect.ask.2': '“Roda o meu prompt apply” ou só “prompt apply”',
  'dialogs.connect.ask.3': '“Usa a minha skill cover-letters para esta vaga”',
  'dialogs.connect.ask.4': '“Salva isso como um prompt chamado revisão semanal”',
  'dialogs.connect.ask.5':
    '“Adiciona isso à nota de hoje” · “Quais tarefas estão abertas em Jobs?”',
  'dialogs.connect.copyFailed': 'Não foi possível copiar. Selecione o texto e copie.',
  'dialogs.connect.justNow': 'agora mesmo',
  'dialogs.connect.minutesAgo.one': 'há {n} minuto',
  'dialogs.connect.minutesAgo.other': 'há {n} minutos',
  'dialogs.connect.hoursAgo.one': 'há {n} hora',
  'dialogs.connect.hoursAgo.other': 'há {n} horas',
  'dialogs.connect.daysAgo.one': 'há {n} dia',
  'dialogs.connect.daysAgo.other': 'há {n} dias',
  'dialogs.connect.err.expired':
    'Este pedido expirou. Use o Claude de novo para criar outro e depois aprove.',
  'dialogs.connect.err.state': 'Esta conexão mudou nesse meio-tempo. A lista foi atualizada.',
  'dialogs.connect.err.notFound': 'Esta conexão não existe mais.',
  'dialogs.connect.err.other': 'Não foi possível atualizar a conexão. Tente de novo.',
  'dialogs.connect.err.load': 'Não foi possível carregar as conexões do Claude. Tente Atualizar.',
  'dialogs.connect.state.pending': 'Aguardando aprovação',
  'dialogs.connect.state.revoked': 'Revogada',
  'dialogs.connect.state.approved': 'Aprovada',
  'dialogs.connect.requested': 'Solicitada {when}',
  'dialogs.connect.revokedWhen': 'Revogada {when}',
  'dialogs.connect.approvedWhen': 'Aprovada {when}',
  'dialogs.connect.lastUsed': '{approved} · Último uso {when}',
  'dialogs.connect.list.heading': 'Conexões do Claude',
  'dialogs.connect.list.refreshAria': 'Atualizar as conexões do Claude',
  'dialogs.connect.list.refresh': 'Atualizar',
  'dialogs.connect.list.hint':
    'Aprove uma conexão só se você acabou de conectar o Claude. Revogue qualquer uma que você não reconheça.',
  'dialogs.connect.list.empty': 'Nenhuma conexão do Claude ainda.',
  'dialogs.connect.what.requested': 'conexão solicitada {when}',
  'dialogs.connect.what.approved': 'conexão aprovada {when}',
  'dialogs.connect.approveAria': 'Aprovar {what}',
  'dialogs.connect.revokeAria': 'Revogar {what}',
  'dialogs.connect.approve': 'Aprovar',
  'dialogs.connect.revoke': 'Revogar',

  // Delete account
  'dialogs.deleteAccount.title': 'Excluir conta',
  'dialogs.deleteAccount.mismatch': 'Isso não corresponde ao e-mail da sua conta.',
  'dialogs.deleteAccount.intro':
    'Isto exclui para sempre a sua conta, {email}, e faz você sair em todos os dispositivos. Não dá para desfazer.',
  'dialogs.deleteAccount.owned':
    'Estas bibliotecas que são suas serão excluídas para todos que têm acesso, com todas as notas, o histórico e os arquivos:',
  'dialogs.deleteAccount.noneOwned':
    'Você não é dono de nenhuma biblioteca, então nenhuma será excluída.',
  'dialogs.deleteAccount.left':
    'Você será removido destas bibliotecas compartilhadas; elas continuam com os donos:',
  'dialogs.deleteAccount.confirm': 'Para confirmar, digite seu e-mail, {email}',
  'dialogs.deleteAccount.deleting': 'Excluindo…',

  // Move to folder
  'dialogs.move.title': 'Mover “{name}”',
  'dialogs.move.folder': 'Pasta',
  'dialogs.move.hint.note': 'Os links para ela pelo nome continuam funcionando.',
  'dialogs.move.hint.file':
    'As incorporações pelo nome continuam encontrando o arquivo, a não ser que um arquivo com o mesmo nome fique mais perto da nota.',
  'dialogs.move.hint.folder':
    'As notas, subpastas e anexos vão junto. Os links pelo nome continuam funcionando.',

  // Publish
  'dialogs.publish.intro':
    'Qualquer pessoa com o link poderá ler “{title}”, sem entrar. Links para outras notas aparecem como texto simples. Os buscadores são orientados a não indexá-la.',
  'dialogs.publish.publish': 'Publicar',
  'dialogs.publish.published':
    '“{title}” está publicada. Qualquer pessoa com este link pode ler o texto atual.',
  'dialogs.publish.link': 'Link público',
  'dialogs.publish.stop': 'Parar de publicar',
  'dialogs.publish.copied': 'Link copiado.',
  'dialogs.publish.copyFailed': 'Não foi possível copiar. Selecione o link e copie.',
  'dialogs.publish.copyLink': 'Copiar link',
  'dialogs.publish.titlePublished': 'Publicada na web',
  'dialogs.publish.titlePublish': 'Publicar na web',

  // Export / import
  'dialogs.export.titleFolder': 'Baixar “{folder}”',
  'dialogs.export.titleVault': 'Exportar “{name}”',
  'dialogs.export.introFolder':
    'Um .zip com as notas desta pasta e das subpastas como arquivos Markdown, e os arquivos que elas incorporam em attachments/. O link para baixar funciona por um dia.',
  'dialogs.export.introVault':
    'Um .zip com cada nota como um arquivo Markdown na sua pasta, e os anexos em attachments/. O link para baixar funciona por um dia.',
  'dialogs.export.ready': 'Sua exportação está pronta.',
  'dialogs.export.packing': 'Empacotando suas notas…',
  'dialogs.export.starting': 'Iniciando a exportação…',
  'dialogs.export.download': 'Baixar .zip',
  'dialogs.import.title': 'Importar para “{name}”',
  'dialogs.import.intro':
    'Importe um .zip de arquivos Markdown, como um cofre do Obsidian. As notas mantêm suas pastas; uma nota cujo caminho já existe é importada como “nome (imported)”. Os outros arquivos viram anexos.',
  'dialogs.import.file': 'Arquivo zip',
  'dialogs.import.uploading': 'Enviando {name}…',
  'dialogs.import.progress': 'Progresso do envio',
  'dialogs.import.importing': 'Importando {name}…',
  'dialogs.import.finished': 'A importação terminou.',
  'dialogs.import.hide': 'Ocultar',
  'dialogs.import.another': 'Tentar outro arquivo',
  'dialogs.transfer.notZip': 'Escolha um arquivo .zip, como a exportação de um cofre do Obsidian.',
  'dialogs.transfer.empty': 'Esse arquivo está vazio.',
  'dialogs.transfer.tooBig': 'Esse arquivo tem {size}. As importações podem ter até {max}.',
  'dialogs.transfer.notes.one': '{n} nota',
  'dialogs.transfer.notes.other': '{n} notas',
  'dialogs.transfer.attachments.one': '{n} anexo',
  'dialogs.transfer.attachments.other': '{n} anexos',
  'dialogs.transfer.imported': 'Importados: {notes} e {files}.',
  'dialogs.transfer.skipped.one': '{n} arquivo foi ignorado.',
  'dialogs.transfer.skipped.other': '{n} arquivos foram ignorados.',
  'dialogs.transfer.renamed.one': '{n} foi renomeado para evitar conflito.',
  'dialogs.transfer.renamed.other': '{n} foram renomeados para evitar conflito.',
  'dialogs.transfer.badArchive': 'Esse arquivo não é um zip que conseguimos ler.',
  'dialogs.transfer.archiveTooLarge': 'Esse arquivo é grande demais para importar.',
  'dialogs.transfer.jobFailed': 'A tarefa falhou. Tente de novo mais tarde.',
  'dialogs.transfer.jobFailedCode': 'A tarefa falhou ({code}). Tente de novo mais tarde.',
  'dialogs.transfer.exportRunning':
    'Já há uma exportação desta biblioteca em andamento. Tente de novo em alguns minutos.',
  'dialogs.transfer.importRunning':
    'Já há uma importação para esta biblioteca em andamento. Tente de novo em alguns minutos.',
  'dialogs.transfer.exportFailed': 'Não foi possível exportar. {reason}',
  'dialogs.transfer.importFailed': 'Não foi possível importar. {reason}',

  // Failed folders
  'dialogs.failedFolders.title': 'Mudanças de pasta que não sincronizaram',
  'dialogs.failedFolders.intro':
    'O servidor recusou estas. Descarte-as; as pastas passam a aparecer como estão no servidor.',
  'dialogs.failedFolders.mkdir': 'Nova pasta',
  'dialogs.failedFolders.rmdir': 'Excluir pasta',
  'dialogs.failedFolders.discard': 'Descartar',

  // Install on iOS
  'dialogs.installIos.title': 'Instalar o {brand} neste dispositivo',
  'dialogs.installIos.1':
    'Toque em {share} na barra do Safari (o quadrado com uma seta para cima).',
  'dialogs.installIos.share': 'Compartilhar',
  'dialogs.installIos.2': 'Role para baixo e toque em {add}.',
  'dialogs.installIos.addHome': 'Adicionar à Tela de Início',
  'dialogs.installIos.3':
    'Toque em {add}. O {brand} passa a abrir pelo ícone, em tela cheia, e funciona offline.',
  'dialogs.installIos.add': 'Adicionar',

  // Share target
  'dialogs.shareTarget.heading': 'Salvar no {brand}',
  'dialogs.shareTarget.error':
    'Não foi possível receber o que foi compartilhado. Tente compartilhar de novo.',
  'dialogs.shareTarget.backToNotes': 'Voltar às notas',
  'dialogs.shareTarget.noEditable':
    'Você precisa de uma biblioteca que possa editar para salvar isto. Crie uma ou peça para virar editor.',
  'dialogs.shareTarget.needTitle': 'Digite um título.',
  'dialogs.shareTarget.library': 'Biblioteca',
  'dialogs.shareTarget.title': 'Título',
  'dialogs.shareTarget.savedAs': 'Salva como {path}',
  'dialogs.shareTarget.preview': 'O que será salvo',
  'dialogs.shareTarget.loading': 'Carregando os arquivos compartilhados…',
  'dialogs.shareTarget.tooBig': 'Grande demais para anexar ({size}); ficou de fora',
  'dialogs.shareTarget.nothing': 'Nada foi compartilhado.',
  'dialogs.shareTarget.save': 'Salvar nota',

  // Prompt library
  'dialogs.prompts.heading': 'Prompts',
  'dialogs.prompts.filter': 'Filtrar prompts',
  'dialogs.prompts.filterPlaceholder': 'Filtrar prompts…',
  'dialogs.prompts.new': 'Novo prompt',
  'dialogs.prompts.count.one': '{n} prompt',
  'dialogs.prompts.count.other': '{n} prompts',
  'dialogs.prompts.intro':
    '{count} em {library}. Abra um para preencher e enviar ao Claude, ou peça ao Claude para rodá-lo pelo nome.',
  'dialogs.prompts.first': ' O Claude vê os primeiros {n}.',
  'dialogs.prompts.loadFailed': 'Não foi possível carregar os prompts. {error}',
  'dialogs.prompts.emptyEditor': 'Escreva seu primeiro prompt',
  'dialogs.prompts.emptyViewer': 'Nenhum prompt aqui ainda',
  'dialogs.prompts.emptyText':
    'Um prompt é algo que você pede ao Claude várias vezes. Palavras entre chaves duplas, como {code}, viram campos que você preenche a cada vez; os arquivos que você soltar vão junto.',
  'dialogs.prompts.goToNote': 'Ir para uma nota',
  'dialogs.prompts.example': 'Por exemplo',
  'dialogs.prompts.exampleTitle': 'Explique de forma simples',
  'dialogs.prompts.exampleText':
    'Explique {topic} para mim como se eu fosse iniciante, em menos de 200 palavras, com um exemplo do dia a dia.',
  'dialogs.prompts.notes.one': '{n} nota nesta biblioteca.',
  'dialogs.prompts.notes.other': '{n} notas nesta biblioteca.',
  'dialogs.prompts.noMatch': 'Nenhum prompt corresponde a “{query}”.',
  'dialogs.prompts.notOnDevice': 'Ainda não está neste dispositivo.',
  'dialogs.prompts.files.one': '{n} arquivo',
  'dialogs.prompts.files.other': '{n} arquivos',

  // Prompt panel
  'dialogs.promptPanel.attachedFile': '(arquivo anexado: {name})',
  'dialogs.promptPanel.attachHint.one': ' Anexe o arquivo você mesmo.',
  'dialogs.promptPanel.attachHint.other': ' Anexe os {n} arquivos você mesmo.',
  'dialogs.promptPanel.cantCopy': 'Este navegador não consegue copiar. Selecione o texto na nota.',
  'dialogs.promptPanel.copyFailed': 'Não foi possível copiar o prompt.',
  'dialogs.promptPanel.copied': 'Prompt copiado.{hint}',
  'dialogs.promptPanel.tooLong':
    'Longo demais para abrir direto: prompt copiado, cole no Claude.{hint}',
  'dialogs.promptPanel.opened': 'Aberto no Claude.{hint}',
  'dialogs.promptPanel.noFileShare':
    'Este dispositivo não compartilha arquivos: compartilhando só o texto.{hint}',
  'dialogs.promptPanel.filesReady': 'Os arquivos estão prontos.',
  'dialogs.promptPanel.share': 'Compartilhar',
  'dialogs.promptPanel.shareFailed': 'Não foi possível compartilhar o prompt.',
  'dialogs.promptPanel.filled': '{filled} de {total} preenchidos',
  'dialogs.promptPanel.noFields': 'sem campos',
  'dialogs.promptPanel.use': 'Usar este prompt',
  'dialogs.promptPanel.emptyHint': 'Campos vazios ficam como {code} no prompt.',
  'dialogs.promptPanel.attached': 'Arquivos anexados',
  'dialogs.promptPanel.notInLibrary': ' (não está nesta biblioteca)',
  'dialogs.promptPanel.copy': 'Copiar prompt',
  'dialogs.promptPanel.open': 'Abrir no Claude',
  'dialogs.promptPanel.preparing': 'Preparando…',
  'dialogs.promptPanel.shareMenu': 'Compartilhar…',

  // Skill library
  'dialogs.skills.heading': 'Skills',
  'dialogs.skills.filter': 'Filtrar skills',
  'dialogs.skills.filterPlaceholder': 'Filtrar skills…',
  'dialogs.skills.new': 'Nova skill',
  'dialogs.skills.count.one': '{n} skill',
  'dialogs.skills.count.other': '{n} skills',
  'dialogs.skills.intro':
    '{count} em {library}. O Claude usa uma quando o seu pedido corresponde à descrição dela; baixe uma para enviá-la ao Claude.',
  'dialogs.skills.loadFailed': 'Não foi possível carregar as skills. {error}',
  'dialogs.skills.emptyEditor': 'Crie sua primeira skill',
  'dialogs.skills.emptyViewer': 'Nenhuma skill aqui ainda',
  'dialogs.skills.emptyText':
    'Uma skill ensina ao Claude um tipo de tarefa: um {file} com um nome, uma descrição de quando usá-la e os passos. As notas e arquivos da pasta dela vão junto. O Claude a encontra pelo conector, ou baixe e envie ao Claude.',
  'dialogs.skills.noMatch': 'Nenhuma skill corresponde a “{query}”.',
  'dialogs.skills.needsFixing': 'Precisa de ajuste',
  'dialogs.skills.downloadAria': 'Baixar {name} para o Claude (.zip)',
  'dialogs.skills.download': 'Baixar para o Claude (.zip)',

  // Sharing
  'dialogs.sharing.role.owner': 'Dono',
  'dialogs.sharing.role.editor': 'Editor',
  'dialogs.sharing.role.viewer': 'Leitor',
  'dialogs.sharing.roleWord.owner': 'dono',
  'dialogs.sharing.roleWord.editor': 'editor',
  'dialogs.sharing.roleWord.viewer': 'leitor',
  'dialogs.sharing.err.alreadyMember':
    'Essa pessoa já tem acesso a esta biblioteca ou tem um convite pendente.',
  'dialogs.sharing.err.ownerImmutable':
    'O acesso do dono da biblioteca não pode ser alterado nem removido.',
  'dialogs.sharing.err.invalidEmail': 'Isso não parece um endereço de e-mail.',
  'dialogs.sharing.err.memberNotFound': 'Essa pessoa não tem mais acesso. A lista foi atualizada.',
  'dialogs.sharing.err.busy': 'A biblioteca está ocupada agora. Tente de novo.',
  'dialogs.sharing.err.forbidden': 'Só o dono da biblioteca pode gerenciar quem tem acesso.',
  'dialogs.sharing.err.other': 'Algo deu errado ({code}). Tente de novo.',
  'dialogs.sharing.badgeTitle': 'Biblioteca compartilhada · você é {role}',
  'dialogs.sharing.badgeSr': 'Biblioteca compartilhada, seu papel:',
  'dialogs.sharing.title': 'Compartilhar “{name}”',
  'dialogs.sharing.youreEditor':
    'Você é editor aqui. Só o dono pode convidar pessoas ou mudar o acesso.',
  'dialogs.sharing.youreViewer':
    'Você é leitor aqui. Só o dono pode convidar pessoas ou mudar o acesso.',
  'dialogs.sharing.people': 'Pessoas com acesso',
  'dialogs.sharing.loadFailed': 'Não foi possível carregar os membros. {error}',
  'dialogs.sharing.members': 'Membros',
  'dialogs.sharing.you': ' (você)',
  'dialogs.sharing.notSignedIn': 'Ainda não entrou',
  'dialogs.sharing.invited': 'Convidado',
  'dialogs.sharing.roleFor': 'Papel de {name}',
  'dialogs.sharing.removeAria': 'Remover {name}',
  'dialogs.sharing.remove': 'Remover',
  'dialogs.sharing.leave': 'Sair da biblioteca',
  'dialogs.sharing.cancelInviteTitle': 'Cancelar o convite?',
  'dialogs.sharing.removeTitle': 'Remover o acesso?',
  'dialogs.sharing.cancelInviteText': '{email} não terá acesso a “{name}” ao entrar.',
  'dialogs.sharing.removeText': '{who} vai perder o acesso a “{name}”.',
  'dialogs.sharing.cancelInvite': 'Cancelar convite',
  'dialogs.sharing.leaveTitle': 'Sair da biblioteca?',
  'dialogs.sharing.leaveText':
    'Você vai perder o acesso a “{name}”. Para voltar, o dono precisa convidar você de novo.',
  'dialogs.sharing.needEmail': 'Digite um endereço de e-mail primeiro.',
  'dialogs.sharing.inviteByEmail': 'Convidar por e-mail',
  'dialogs.sharing.role': 'Papel',
  'dialogs.sharing.invite': 'Convidar',
  'dialogs.sharing.doneInvited':
    'A pessoa terá acesso na primeira vez que entrar com o Google usando {email}.',
  'dialogs.sharing.doneEditor': '{who} agora pode abrir esta biblioteca como editor.',
  'dialogs.sharing.doneViewer': '{who} agora pode abrir esta biblioteca como leitor.',

  // Note downloads
  'dialogs.download.fetchFailed': 'Não foi possível buscar “{name}” ({status}).',
  'dialogs.download.printFailed': 'Não foi possível preparar a página para imprimir.',
  'dialogs.download.attachment': 'Anexo: ',
  'dialogs.download.heading': 'Baixar',
  'dialogs.download.markdown': 'Markdown (.md)',
  'dialogs.download.zip': 'Markdown com anexos (.zip)',
  'dialogs.download.pdf': 'PDF…',
};
