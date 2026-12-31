import { callbackButton, type CallbackButton } from '@roi-dealer/telegram';

/** Buttons of «Мой день» (`day.ts`): `dy:<action>:<thing>`. */
export const DAY_PREFIX = 'dy';

/** Opens the most important thing of the day; under a result it saves the person a command. */
export const nextThingButton = (label = '▶️ Следующее дело'): CallbackButton =>
  callbackButton(label, `${DAY_PREFIX}:n`);
