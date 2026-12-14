// French text by English text. Each area keeps its own file; later files win on a duplicate.
import { CORE } from './core';
import { SITE } from './site';
import { GAME } from './game';
import { TEAMSITE } from './teamsite';
import { FEATURES } from './features';
import { EMAILS } from './emails';

export const FR: Record<string, string> = { ...CORE, ...SITE, ...GAME, ...TEAMSITE, ...FEATURES, ...EMAILS };
