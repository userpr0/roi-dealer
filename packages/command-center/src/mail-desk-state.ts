import type { Database, MailboxDay } from '@roi-dealer/database';
import {
  mailboxDailyCap,
  type Actor,
  type CalendarDay,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { moduleStateOf } from '@roi-dealer/modules';
import { MAILBOX_MODULE_KEY } from '@roi-dealer/outreach';
import { loadAutomationControl } from './kill-switch.js';

/*
 * The mail desk as the bot sees it (phase 44, step 2b-4; ADR-0031). The worker holds Google's keys,
 * sends what people approved and reads what came back; the bot has no key and never opens a mailbox.
 * It knows the worker's settings from its heartbeat, the switches, and how many letters each mailbox
 * has sent and still has to send.
 */

export interface DeskState {
  /** The worker has the settings of our application at Google: mailboxes can be connected. */
  readonly ready: boolean;
  /** Why nothing is sent and nothing is read now, in words for a person. */
  readonly stopped?: string | undefined;
}

export async function deskState({
  modules,
  repositories,
  services,
}: Pick<Database, 'modules' | 'repositories' | 'services'>): Promise<DeskState> {
  const worker = (await services.heartbeats()).find((beat) => beat.service === 'worker');
  const ready = worker?.setup['mailboxes'] === true;
  if ((await loadAutomationControl(repositories)).status === 'paused') {
    return {
      ready,
      stopped:
        '⏸ Автоматика на паузе: система не отправляет письма и не читает почту. Включить — /resume.',
    };
  }
  if (moduleStateOf(await modules.control(MAILBOX_MODULE_KEY)) !== 'on') {
    return {
      ready,
      stopped:
        '⏸ «Ящики писем» выключены: система не отправляет письма и не читает почту. Включить — /modules.',
    };
  }
  return { ready };
}

/** Connected mailboxes send and read now. */
export const deskWorks = ({ ready, stopped }: DeskState): boolean => ready && stopped === undefined;

/** A mailbox and its place for letters to new companies on a letters' day. */
export interface MailboxRoom {
  readonly mailbox: OutreachMailbox;
  readonly load: MailboxDay;
  /** What it may send on the day at most. */
  readonly cap: number;
}

/** Every mailbox of a seller with its room on `today`, paused ones too. */
export async function mailboxRooms(
  database: Pick<Database, 'repositories' | 'outreach'>,
  seller: Actor,
  today: CalendarDay,
  actor: Actor = seller,
): Promise<MailboxRoom[]> {
  const rooms: MailboxRoom[] = [];
  for (const mailbox of await database.repositories.outreachMailboxes.listBySeller(seller)) {
    const load = await database.outreach.mailboxDay(mailbox.id, today, actor);
    rooms.push({ mailbox, load, cap: mailboxDailyCap(load.firstSentOn, today) });
  }
  return rooms;
}

/** How many letters still fit in the day: an approved letter has taken its place already. */
export const placesLeft = ({ cap, load }: Pick<MailboxRoom, 'cap' | 'load'>): number =>
  Math.max(0, cap - load.sentToday - load.approved);

/** The mailbox sends and reads through the system. */
export const isConnected = (mailbox: OutreachMailbox): boolean => mailbox.connectedAt !== undefined;

/** Letters left from a mailbox the system does not read now: only a person sees their answers. */
export const answersUnseen = (
  rooms: readonly Pick<MailboxRoom, 'load' | 'mailbox'>[],
  desk: DeskState,
): boolean =>
  rooms.some(
    ({ load, mailbox }) =>
      load.firstSentOn !== undefined && !(isConnected(mailbox) && deskWorks(desk)),
  );
