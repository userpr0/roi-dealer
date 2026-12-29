/*
 * robots.txt (RFC 9309), enough for the site robot of phase 44: the robot reads only pages a site
 * allows (§2.21). Groups are chosen by the robot's product token, else `*`; the longest matching
 * rule wins and `Allow` wins a tie; `*` matches any characters and a final `$` ends the path.
 */

export interface RobotsRule {
  readonly allow: boolean;
  readonly pattern: string;
}

export interface RobotsGroup {
  /** Lower-case product tokens of the group's `User-agent` lines. */
  readonly agents: readonly string[];
  readonly rules: readonly RobotsRule[];
}

export interface RobotsRules {
  readonly groups: readonly RobotsGroup[];
}

/** No robots.txt, or one the robot may not read for a client reason (4xx): everything allowed. */
export const ALLOW_ALL: RobotsRules = { groups: [] };

/** A robots.txt that could not be read for a server reason (5xx, network): nothing allowed. */
export const DISALLOW_ALL: RobotsRules = {
  groups: [{ agents: ['*'], rules: [{ allow: false, pattern: '/' }] }],
};

export function parseRobots(text: string): RobotsRules {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let current: { agents: string[]; rules: RobotsRule[] } | undefined;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (current === undefined || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current === undefined) continue;
    if (key === 'allow' || key === 'disallow') {
      // An empty Disallow allows everything: it adds no rule.
      if (value === '' && key === 'disallow') continue;
      current.rules.push({ allow: key === 'allow', pattern: value });
    }
  }
  return { groups };
}

/**
 * Whether a rule's pattern matches the path: the parts between `*` one after another, each at its
 * first place. No regular expression: a robots.txt is anyone's text, and many `*` in one could
 * hold the robot.
 */
function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const [first = '', ...rest] = (anchored ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(first)) return false;
  const last = anchored ? rest.pop() : undefined;
  let at = first.length;
  for (const part of rest) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!anchored) return true;
  // Without a `*` the whole path is the pattern; with one, the last part ends the path.
  if (last === undefined) return at === path.length;
  return path.length - last.length >= at && path.endsWith(last);
}

/** Whether a robot with this product token may read the path (with its query string). */
export function robotsAllows(rules: RobotsRules, productToken: string, path: string): boolean {
  const token = productToken.toLowerCase();
  const specific = rules.groups.filter((group) => group.agents.includes(token));
  const chosen =
    specific.length > 0 ? specific : rules.groups.filter((group) => group.agents.includes('*'));
  let best: RobotsRule | undefined;
  for (const rule of chosen.flatMap((group) => group.rules)) {
    if (!patternMatches(rule.pattern, path)) continue;
    if (
      best === undefined ||
      rule.pattern.length > best.pattern.length ||
      (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)
    ) {
      best = rule;
    }
  }
  return best === undefined || best.allow;
}
