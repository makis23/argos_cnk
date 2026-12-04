// apps/server/src/modules/sem/feed-quality-check/config/spellChecker.ts

import path from 'path';
import env from '../../../../config/env';


export const spellCheckerConfig = {
  dictPath: env.DICT_PATH
};