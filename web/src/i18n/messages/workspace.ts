/** Strings for the workspace area; keys start with "workspace.". */
export const en = {
  // The views' names (phone top strip).
  'workspace.view.prompts': 'Prompts',
  'workspace.view.skills': 'Skills',
  'workspace.view.tasks': 'Tasks',
  'workspace.view.trash': 'Trash',
  'workspace.view.share': 'Share',
  'workspace.home': 'Home',
  'workspace.skipToNote': 'Skip to note',
  'workspace.closeFolders': 'Close folders',

  // Errors and generic toasts.
  'workspace.error.server': 'The server said “{code}” ({status}).',
  'workspace.error.generic': 'Something went wrong. {detail}',
  'workspace.error.save': 'Couldn’t save. {detail}',
  'workspace.undo': 'Undo',
  'workspace.restoredAs': 'Restored as “{name}”.',
  'workspace.movedToTrash': 'Moved “{name}” to the trash.',
  'workspace.movedTo': 'Moved “{name}” to {folder}.',
  'workspace.theNote': 'the note',
  'workspace.trash.undoGone': 'Couldn’t undo; the note was already removed.',

  // Sharing out.
  'workspace.share.linkCopied': 'Link copied.',
  'workspace.share.copiedMarkdown': 'Copied the note as Markdown.',
  'workspace.share.unavailable': 'Sharing isn’t available in this browser.',
  'workspace.shareFile.failedDetail': 'Couldn’t share “{name}”. {detail}',
  'workspace.shareFile.failed': 'Couldn’t share “{name}”.',
  'workspace.shareFile.ready': '“{name}” is ready to share.',
  'workspace.shareFile.share': 'Share',
  'workspace.shareFile.unsupported': 'This browser can’t share files.',

  // The installed app.
  'workspace.update.ready': 'A new version of {brand} is ready.',
  'workspace.update.reload': 'Reload',

  // Deleting a folder with what it holds.
  'workspace.folderDelete.keptOne':
    'Kept “{title}” in “{name}”: changed meanwhile or not yet saved. The rest went to the trash.',
  'workspace.folderDelete.keptMany':
    'Kept {n} notes in “{name}”: changed meanwhile or not yet saved. The rest went to the trash.',
  'workspace.folderDelete.deleted': 'Deleted “{name}”.',
  'workspace.folderDelete.empty': 'The empty folder “{name}” will be removed.',
  'workspace.folderDelete.summary': '“{name}” and everything in it go to the trash: {list}.',
  'workspace.folderDelete.and': '{list} and {last}',
  'workspace.folderDelete.notes.one': '{n} note',
  'workspace.folderDelete.notes.other': '{n} notes',
  'workspace.folderDelete.attachments.one': '{n} attachment',
  'workspace.folderDelete.attachments.other': '{n} attachments',
  'workspace.folderDelete.subfolders.one': '{n} subfolder',
  'workspace.folderDelete.subfolders.other': '{n} subfolders',

  // "Deleted by …" in the trash.
  'workspace.nameOf.you': 'you',
  'workspace.nameOf.someone': 'someone else',

  // Pins and the daily note.
  'workspace.pins.tooMany': 'You can pin up to 50 notes. Unpin one first.',
  'workspace.pins.failed': 'Couldn’t update your pins. {detail}',
  'workspace.daily.readOnly':
    'There’s no daily note for today, and this library is read-only for you.',

  // Sync events for notes that aren't open.
  'workspace.sync.kept': '“{title}” was changed on another device, so it was kept.',
  'workspace.sync.renamed': '“{requested}” was saved as “{saved}”, because that name was taken.',
  'workspace.sync.recreated':
    '“{title}” was deleted on another device; your changes were saved as a new note.',
  'workspace.sync.folderFailed': 'A folder change couldn’t sync.',
  'workspace.sync.noteFailed':
    'Some offline changes couldn’t sync. Open the note to copy or discard them.',
  'workspace.sync.conflict':
    '“{title}” changed on another device. Your offline edits are kept: open it to choose.',

  // Moving notes and folders.
  'workspace.folderMove.renamed': 'Renamed “{from}” to “{to}”.',
  'workspace.folderMove.slash':
    'Folder names can’t contain a slash. To put it elsewhere, use Move to folder….',
  'workspace.folderMove.failed': 'The folder couldn’t be moved{detail}. Try again later.',
  'workspace.folderMove.taken': 'There’s already a folder or note at “{path}”.',
  'workspace.folderMove.gone':
    'This folder no longer exists. It may have been moved or deleted on another device.',
  'workspace.folderMove.invalid':
    'A folder can’t be moved into itself, and folder names can’t use : * ? " < > | or start with a dot.',
  'workspace.folderMove.busy':
    'Another folder is being moved in this library. Try again when it’s done.',
  'workspace.folderMove.error': 'Couldn’t move the folder. {detail}',
  'workspace.folderMove.skipped.one': '{n} item stayed in “{from}” because the name was taken.',
  'workspace.folderMove.skipped.other': '{n} items stayed in “{from}” because the name was taken.',
  'workspace.folderMove.notFlushed': 'Some changes haven’t synced yet. Try again once they have.',
  'workspace.folderMove.notReady': 'The library isn’t ready yet. Try again in a moment.',
  'workspace.folderMove.lostTouch':
    'Lost the connection while the folder was moving. The move goes on, and the sidebar catches up once you’re back online.',
  'workspace.folderMove.offline': 'Folders can only be moved while online.',
  'workspace.move.noteGone': 'That note no longer exists.',
  'workspace.move.conflict': 'This note was changed on another device. Try again.',
  'workspace.move.noteTaken': 'There’s already a note at “{path}”.',
  'workspace.move.fileGone': 'That attachment no longer exists.',
  'workspace.link.readOnly': 'That note doesn’t exist, and this library is read-only for you.',
  'workspace.preview.notOffline': 'This note isn’t available offline yet.',

  // Skills.
  'workspace.skill.noSkillFile': 'There is no {file} in that folder.',
  'workspace.skill.downloadFailed': 'Couldn’t download the skill. {detail}',

  // Note menus.
  'workspace.menu.moveOrRename': 'Move or rename…',
  'workspace.menu.moveToFolder': 'Move to folder…',
  'workspace.menu.attachFile': 'Attach file…',
  'workspace.menu.publishedLink': 'Published link…',
  'workspace.menu.publish': 'Publish to web…',
  'workspace.menu.unpin': 'Unpin',
  'workspace.menu.pin': 'Pin to sidebar',
  'workspace.menu.history': 'Version history',
  'workspace.menu.trash': 'Move to trash',
  'workspace.menu.rename': 'Rename…',
  'workspace.menu.openBeside': 'Open beside',
  'workspace.menu.downloadMd': 'Download (.md)',
  'workspace.menu.goToHeading': 'Go to heading…',
  'workspace.menu.closeColumn': 'Close column',
  'workspace.menu.noteActions': 'Note actions',
  'workspace.download.noteFailed': 'Couldn’t download the note. {detail}',
  'workspace.download.pdfFailed': 'Couldn’t prepare the PDF. {detail}',
  'workspace.download.failed': 'Couldn’t download “{title}”. {detail}',

  // The active column's tools.
  'workspace.tools.publishedTitle': 'Anyone with the link can read this note',
  'workspace.tools.published': 'Published',
  'workspace.tools.readTitle': 'Read ({shortcut})',
  'workspace.tools.read': 'Read',
  'workspace.tools.focusTitle': 'Focus ({shortcut})',
  'workspace.tools.focus': 'Focus',

  // No library yet.
  'workspace.empty.title': 'Create your first library',
  'workspace.empty.text':
    'A library holds your notes and folders. You can share it with others later.',
  'workspace.newPrompt': 'New prompt',

  // Dialogs.
  'workspace.fromTemplate.title': 'New note from “{title}”',
  'workspace.noteName': 'Note name',
  'workspace.fromTemplate.hint': 'Use “/” to put it in a folder, like Meetings/Kickoff.',
  'workspace.fromTemplate.submit': 'Create note',
  'workspace.newLibrary': 'New library',
  'workspace.libraryName': 'Library name',
  'workspace.newLibrary.submit': 'Create library',
  'workspace.renameLibrary': 'Rename library',
  'workspace.newSkill.title': 'New skill',
  'workspace.newSkill.label': 'Skill name',
  'workspace.newSkill.hint':
    'Lowercase letters, digits and hyphens, like cover-letters: Claude knows the skill by it.',
  'workspace.newSkill.submit': 'Create skill',
  'workspace.newSkill.invalid': 'Use letters or digits in the name.',
  'workspace.newSkill.taken': 'There is already a skill folder “{name}”.',
  'workspace.newFolder.title': 'New folder',
  'workspace.newFolder.label': 'Folder path',
  'workspace.newFolder.hint': 'Use “/” for nested folders, like Projects/2027.',
  'workspace.newFolder.submit': 'Create folder',
  'workspace.newFolder.empty': 'Enter a folder name.',
  'workspace.newFolder.exists': '“{name}” already exists.',
  'workspace.deleteFolder.title': 'Delete folder?',
  'workspace.deleteFolder.confirm': 'Delete folder',
  'workspace.renameTitle': 'Rename “{name}”',
  'workspace.folderName': 'Folder name',
  'workspace.moveNote.title': 'Move or rename note',
  'workspace.moveNote.label': 'Path in the library',
  'workspace.moveNote.hint': 'Change the folder part to move it, like Archive/2026/Plan.',
  'workspace.changed.title': 'This note changed since you opened it',
  'workspace.changed.message':
    'A newer version (v{version}, saved {date}) exists. Move “{title}” to the trash anyway? You can restore it from the trash for 30 days.',
  'workspace.changed.confirm': 'Move to trash anyway',
  'workspace.discard.title': 'Delete this note?',
  'workspace.discard.message':
    'This note has changes that haven’t synced yet. Deleting it discards them.',
  'workspace.renameNote.empty': 'Enter a name.',
  'workspace.renameNote.slash': 'Names can’t contain “/”. Use Move to folder… to move the note.',
  'workspace.signOut.title': 'Sign out with changes not synced?',
  'workspace.signOut.message.one':
    '{n} change made offline haven’t reached the server yet. Signing out removes this device’s copy of your notes, and those changes with it.',
  'workspace.signOut.message.other':
    '{n} changes made offline haven’t reached the server yet. Signing out removes this device’s copy of your notes, and those changes with it.',
  'workspace.signOut.confirm': 'Sign out anyway',
  'workspace.settings.noLibrary': 'No library is open.',
  'workspace.settings.saved': '“{name}” settings saved.',
  'workspace.left': 'You left “{name}”.',
  'workspace.history.notOpen': 'The note is not open.',
} satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'workspace.view.prompts': 'Prompts',
  'workspace.view.skills': 'Skills',
  'workspace.view.tasks': 'Tarefas',
  'workspace.view.trash': 'Lixeira',
  'workspace.view.share': 'Compartilhar',
  'workspace.home': 'Início',
  'workspace.skipToNote': 'Pular para a nota',
  'workspace.closeFolders': 'Fechar pastas',

  'workspace.error.server': 'O servidor respondeu “{code}” ({status}).',
  'workspace.error.generic': 'Algo deu errado. {detail}',
  'workspace.error.save': 'Não foi possível salvar. {detail}',
  'workspace.undo': 'Desfazer',
  'workspace.restoredAs': 'Restaurado como “{name}”.',
  'workspace.movedToTrash': '“{name}” foi para a lixeira.',
  'workspace.movedTo': '“{name}” foi movido para {folder}.',
  'workspace.theNote': 'a nota',
  'workspace.trash.undoGone': 'Não foi possível desfazer; a nota já tinha sido removida.',

  'workspace.share.linkCopied': 'Link copiado.',
  'workspace.share.copiedMarkdown': 'A nota foi copiada como Markdown.',
  'workspace.share.unavailable': 'Compartilhar não está disponível neste navegador.',
  'workspace.shareFile.failedDetail': 'Não foi possível compartilhar “{name}”. {detail}',
  'workspace.shareFile.failed': 'Não foi possível compartilhar “{name}”.',
  'workspace.shareFile.ready': '“{name}” está pronto para compartilhar.',
  'workspace.shareFile.share': 'Compartilhar',
  'workspace.shareFile.unsupported': 'Este navegador não consegue compartilhar arquivos.',

  'workspace.update.ready': 'Uma nova versão do {brand} está pronta.',
  'workspace.update.reload': 'Recarregar',

  'workspace.folderDelete.keptOne':
    '“{title}” ficou em “{name}”: foi alterada nesse meio-tempo ou ainda não foi salva. O resto foi para a lixeira.',
  'workspace.folderDelete.keptMany':
    '{n} notas ficaram em “{name}”: foram alteradas nesse meio-tempo ou ainda não foram salvas. O resto foi para a lixeira.',
  'workspace.folderDelete.deleted': '“{name}” foi excluída.',
  'workspace.folderDelete.empty': 'A pasta vazia “{name}” será removida.',
  'workspace.folderDelete.summary': '“{name}” e tudo o que ela contém vão para a lixeira: {list}.',
  'workspace.folderDelete.and': '{list} e {last}',
  'workspace.folderDelete.notes.one': '{n} nota',
  'workspace.folderDelete.notes.other': '{n} notas',
  'workspace.folderDelete.attachments.one': '{n} anexo',
  'workspace.folderDelete.attachments.other': '{n} anexos',
  'workspace.folderDelete.subfolders.one': '{n} subpasta',
  'workspace.folderDelete.subfolders.other': '{n} subpastas',

  'workspace.nameOf.you': 'você',
  'workspace.nameOf.someone': 'outra pessoa',

  'workspace.pins.tooMany': 'Você pode fixar até 50 notas. Desafixe uma primeiro.',
  'workspace.pins.failed': 'Não foi possível atualizar suas notas fixadas. {detail}',
  'workspace.daily.readOnly':
    'Não há nota diária para hoje, e esta biblioteca é somente leitura para você.',

  'workspace.sync.kept': '“{title}” foi alterada em outro dispositivo, então foi mantida.',
  'workspace.sync.renamed':
    '“{requested}” foi salva como “{saved}”, porque esse nome já estava em uso.',
  'workspace.sync.recreated':
    '“{title}” foi excluída em outro dispositivo; suas alterações foram salvas como uma nova nota.',
  'workspace.sync.folderFailed': 'Uma alteração de pasta não pôde ser sincronizada.',
  'workspace.sync.noteFailed':
    'Algumas alterações feitas offline não puderam ser sincronizadas. Abra a nota para copiá-las ou descartá-las.',
  'workspace.sync.conflict':
    '“{title}” mudou em outro dispositivo. Suas edições offline foram mantidas: abra a nota para escolher.',

  'workspace.folderMove.renamed': '“{from}” foi renomeada para “{to}”.',
  'workspace.folderMove.slash':
    'Nomes de pasta não podem conter barra. Para colocá-la em outro lugar, use Mover para pasta….',
  'workspace.folderMove.failed':
    'Não foi possível mover a pasta{detail}. Tente de novo mais tarde.',
  'workspace.folderMove.taken': 'Já existe uma pasta ou nota em “{path}”.',
  'workspace.folderMove.gone':
    'Esta pasta não existe mais. Ela pode ter sido movida ou excluída em outro dispositivo.',
  'workspace.folderMove.invalid':
    'Uma pasta não pode ser movida para dentro dela mesma, e nomes de pasta não podem usar : * ? " < > | nem começar com ponto.',
  'workspace.folderMove.busy':
    'Outra pasta está sendo movida nesta biblioteca. Tente de novo quando terminar.',
  'workspace.folderMove.error': 'Não foi possível mover a pasta. {detail}',
  'workspace.folderMove.skipped.one': '{n} item ficou em “{from}” porque o nome já estava em uso.',
  'workspace.folderMove.skipped.other':
    '{n} itens ficaram em “{from}” porque o nome já estava em uso.',
  'workspace.folderMove.notFlushed':
    'Algumas alterações ainda não foram sincronizadas. Tente de novo quando forem.',
  'workspace.folderMove.notReady':
    'A biblioteca ainda não está pronta. Tente de novo em instantes.',
  'workspace.folderMove.lostTouch':
    'A conexão caiu enquanto a pasta era movida. A movimentação continua, e a barra lateral se atualiza quando você voltar a ficar online.',
  'workspace.folderMove.offline': 'Pastas só podem ser movidas quando você está online.',
  'workspace.move.noteGone': 'Essa nota não existe mais.',
  'workspace.move.conflict': 'Esta nota foi alterada em outro dispositivo. Tente de novo.',
  'workspace.move.noteTaken': 'Já existe uma nota em “{path}”.',
  'workspace.move.fileGone': 'Esse anexo não existe mais.',
  'workspace.link.readOnly': 'Essa nota não existe, e esta biblioteca é somente leitura para você.',
  'workspace.preview.notOffline': 'Esta nota ainda não está disponível offline.',

  'workspace.skill.noSkillFile': 'Não há {file} nessa pasta.',
  'workspace.skill.downloadFailed': 'Não foi possível baixar a skill. {detail}',

  'workspace.menu.moveOrRename': 'Mover ou renomear…',
  'workspace.menu.moveToFolder': 'Mover para pasta…',
  'workspace.menu.attachFile': 'Anexar arquivo…',
  'workspace.menu.publishedLink': 'Link publicado…',
  'workspace.menu.publish': 'Publicar na web…',
  'workspace.menu.unpin': 'Desafixar',
  'workspace.menu.pin': 'Fixar na barra lateral',
  'workspace.menu.history': 'Histórico de versões',
  'workspace.menu.trash': 'Mover para a lixeira',
  'workspace.menu.rename': 'Renomear…',
  'workspace.menu.openBeside': 'Abrir ao lado',
  'workspace.menu.downloadMd': 'Baixar (.md)',
  'workspace.menu.goToHeading': 'Ir para o título…',
  'workspace.menu.closeColumn': 'Fechar coluna',
  'workspace.menu.noteActions': 'Ações da nota',
  'workspace.download.noteFailed': 'Não foi possível baixar a nota. {detail}',
  'workspace.download.pdfFailed': 'Não foi possível preparar o PDF. {detail}',
  'workspace.download.failed': 'Não foi possível baixar “{title}”. {detail}',

  'workspace.tools.publishedTitle': 'Qualquer pessoa com o link pode ler esta nota',
  'workspace.tools.published': 'Publicada',
  'workspace.tools.readTitle': 'Modo leitura ({shortcut})',
  'workspace.tools.read': 'Ler',
  'workspace.tools.focusTitle': 'Foco ({shortcut})',
  'workspace.tools.focus': 'Foco',

  'workspace.empty.title': 'Crie sua primeira biblioteca',
  'workspace.empty.text':
    'Uma biblioteca guarda suas notas e pastas. Você pode compartilhá-la com outras pessoas depois.',
  'workspace.newPrompt': 'Novo prompt',

  'workspace.fromTemplate.title': 'Nova nota a partir de “{title}”',
  'workspace.noteName': 'Nome da nota',
  'workspace.fromTemplate.hint': 'Use “/” para colocá-la em uma pasta, como Reuniões/Início.',
  'workspace.fromTemplate.submit': 'Criar nota',
  'workspace.newLibrary': 'Nova biblioteca',
  'workspace.libraryName': 'Nome da biblioteca',
  'workspace.newLibrary.submit': 'Criar biblioteca',
  'workspace.renameLibrary': 'Renomear biblioteca',
  'workspace.newSkill.title': 'Nova skill',
  'workspace.newSkill.label': 'Nome da skill',
  'workspace.newSkill.hint':
    'Letras minúsculas, dígitos e hifens, como cartas-de-apresentacao: é por esse nome que o Claude conhece a skill.',
  'workspace.newSkill.submit': 'Criar skill',
  'workspace.newSkill.invalid': 'Use letras ou dígitos no nome.',
  'workspace.newSkill.taken': 'Já existe uma pasta de skill “{name}”.',
  'workspace.newFolder.title': 'Nova pasta',
  'workspace.newFolder.label': 'Caminho da pasta',
  'workspace.newFolder.hint': 'Use “/” para pastas dentro de pastas, como Projetos/2027.',
  'workspace.newFolder.submit': 'Criar pasta',
  'workspace.newFolder.empty': 'Digite um nome de pasta.',
  'workspace.newFolder.exists': '“{name}” já existe.',
  'workspace.deleteFolder.title': 'Excluir pasta?',
  'workspace.deleteFolder.confirm': 'Excluir pasta',
  'workspace.renameTitle': 'Renomear “{name}”',
  'workspace.folderName': 'Nome da pasta',
  'workspace.moveNote.title': 'Mover ou renomear nota',
  'workspace.moveNote.label': 'Caminho na biblioteca',
  'workspace.moveNote.hint': 'Mude a parte da pasta para movê-la, como Arquivo/2026/Plano.',
  'workspace.changed.title': 'Esta nota mudou desde que você a abriu',
  'workspace.changed.message':
    'Existe uma versão mais nova (v{version}, salva em {date}). Mover “{title}” para a lixeira mesmo assim? Você pode restaurá-la da lixeira por 30 dias.',
  'workspace.changed.confirm': 'Mover para a lixeira mesmo assim',
  'workspace.discard.title': 'Excluir esta nota?',
  'workspace.discard.message':
    'Esta nota tem alterações que ainda não foram sincronizadas. Excluí-la descarta essas alterações.',
  'workspace.renameNote.empty': 'Digite um nome.',
  'workspace.renameNote.slash':
    'Nomes não podem conter “/”. Use Mover para pasta… para mover a nota.',
  'workspace.signOut.title': 'Sair com alterações não sincronizadas?',
  'workspace.signOut.message.one':
    '{n} alteração feita offline ainda não chegou ao servidor. Sair remove a cópia das suas notas neste dispositivo, e essa alteração junto.',
  'workspace.signOut.message.other':
    '{n} alterações feitas offline ainda não chegaram ao servidor. Sair remove a cópia das suas notas neste dispositivo, e essas alterações junto.',
  'workspace.signOut.confirm': 'Sair mesmo assim',
  'workspace.settings.noLibrary': 'Nenhuma biblioteca está aberta.',
  'workspace.settings.saved': 'Configurações de “{name}” salvas.',
  'workspace.left': 'Você saiu de “{name}”.',
  'workspace.history.notOpen': 'A nota não está aberta.',
};
