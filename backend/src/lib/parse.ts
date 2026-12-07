// Path and markdown rules live in @notes/core; the backend imports them through this seam.
export {
  ancestorFolders,
  isNotePath,
  normalizePath,
  parseNote,
  pathKey,
  titleFromPath,
} from '@notes/core';
