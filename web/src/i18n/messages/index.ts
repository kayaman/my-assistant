/** All catalogs merged. Keys are prefixed by area, so two areas never define the same key. */
import * as common from './common';
import * as dialogs from './dialogs';
import * as landing from './landing';
import * as note from './note';
import * as sidebar from './sidebar';
import * as workspace from './workspace';

export const ALL_EN = {
  ...common.en,
  ...landing.en,
  ...workspace.en,
  ...sidebar.en,
  ...note.en,
  ...dialogs.en,
};

export type MessageKey = keyof typeof ALL_EN;

export const ALL_PT: Record<MessageKey, string> = {
  ...common.ptBR,
  ...landing.ptBR,
  ...workspace.ptBR,
  ...sidebar.ptBR,
  ...note.ptBR,
  ...dialogs.ptBR,
};
