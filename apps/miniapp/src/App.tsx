import { useEffect, useState, type ReactNode } from 'react';
import { apiAddress } from './api-address';
import { kyivTimeText } from './format';
import { Letters } from './pages/Letters';
import { Money } from './pages/Money';
import { System } from './pages/System';
import { Team } from './pages/Team';
import { Today } from './pages/Today';
import { loadPanel, type CardQuery, type Loaded, type Panel } from './panel';
import { Refused } from './refused';
import { telegramApp, tick, useTheme } from './telegram';

const API_URL = apiAddress(import.meta.env.VITE_API_URL, window.location.search);

type Tab = 'today' | 'letters' | 'team' | 'money' | 'system';

const TABS: readonly { readonly tab: Tab; readonly label: string; readonly icon: ReactNode }[] = [
  {
    tab: 'today',
    label: 'Сегодня',
    icon: (
      <>
        <rect x="4" y="5.5" width="16" height="14.5" rx="3" />
        <path d="M4 10h16M8.5 3.5v3.5M15.5 3.5v3.5" />
      </>
    ),
  },
  {
    tab: 'letters',
    label: 'Письма',
    icon: (
      <>
        <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
        <path d="m4.5 7.5 7.5 5.7 7.5-5.7" />
      </>
    ),
  },
  {
    tab: 'team',
    label: 'Команда',
    icon: (
      <>
        <circle cx="9" cy="9" r="3.2" />
        <path d="M3.5 18.5c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5" />
        <path d="M15.2 6.1a3.2 3.2 0 0 1 0 5.8M16.8 13.9c2 .6 3.3 2.2 3.7 4.6" />
      </>
    ),
  },
  {
    tab: 'money',
    label: 'Деньги',
    icon: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M14.8 9.3c-.5-.9-1.5-1.4-2.8-1.4-1.6 0-2.7.8-2.7 2 0 2.9 5.5 1.3 5.5 4.2 0 1.2-1.1 2-2.8 2-1.4 0-2.4-.5-2.9-1.5M12 6.2v11.6" />
      </>
    ),
  },
  {
    tab: 'system',
    label: 'Система',
    icon: (
      <>
        <path d="M4 7.5h9.5M18 7.5h2M4 16.5h2M10.5 16.5H20" />
        <circle cx="15.7" cy="7.5" r="2.2" />
        <circle cx="8.3" cy="16.5" r="2.2" />
      </>
    ),
  },
];

/**
 * The owner's panel (PHASE 13; pages of D-107, ADR-0033): what waits today, the letters, the
 * people with their cards, the money and the system — from `GET /api/panel` and
 * `GET /api/panel/card`. It changes nothing: every decision stays a button in the bot. The build
 * holds no secrets, only the API address.
 */
export function App() {
  useTheme();
  const [shown, setShown] = useState<{ attempt: number; result: Loaded<Panel> }>();
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>('today');
  const [card, setCard] = useState<CardQuery>();

  useEffect(() => {
    const controller = new AbortController();
    void loadPanel(API_URL, telegramApp()?.initData, controller.signal).then((result) => {
      if (!controller.signal.aborted) setShown({ attempt, result });
    });
    return () => {
      controller.abort();
    };
  }, [attempt]);

  const loading = shown?.attempt !== attempt;
  const panel = shown?.result.kind === 'ok' ? shown.result.data : undefined;
  return (
    <>
      <header className="bar-top">
        <span>
          {panel === undefined ? 'ROI Dealer' : `на ${kyivTimeText(panel.generatedAt)}, Киев`}
        </span>
        <button
          type="button"
          className="link"
          disabled={loading}
          onClick={() => {
            tick();
            setAttempt((value) => value + 1);
          }}
        >
          {loading ? 'Загрузка…' : 'Обновить'}
        </button>
      </header>
      <main className={loading && shown !== undefined ? 'stale' : undefined} aria-busy={loading}>
        {shown === undefined ? null : panel === undefined ? (
          shown.result.kind === 'ok' ? null : (
            <Refused result={shown.result} />
          )
        ) : (
          <Current tab={tab} panel={panel} attempt={shown.attempt} card={card} onCard={setCard} />
        )}
      </main>
      {panel === undefined ? null : (
        <nav className="tabs" aria-label="Страницы пульта">
          {TABS.map((item) => (
            <button
              key={item.tab}
              type="button"
              aria-current={item.tab === tab ? 'page' : undefined}
              onClick={() => {
                if (item.tab !== tab) tick();
                setTab(item.tab);
                window.scrollTo({ top: 0 });
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                {item.icon}
              </svg>
              {item.label}
            </button>
          ))}
        </nav>
      )}
    </>
  );
}

function Current({
  tab,
  panel,
  attempt,
  card,
  onCard,
}: {
  readonly tab: Tab;
  readonly panel: Panel;
  readonly attempt: number;
  readonly card: CardQuery | undefined;
  readonly onCard: (query: CardQuery) => void;
}) {
  switch (tab) {
    case 'today':
      return <Today panel={panel} />;
    case 'letters':
      return <Letters letters={panel.letters} />;
    case 'team':
      return (
        <Team team={panel.team} apiUrl={API_URL} attempt={attempt} query={card} onQuery={onCard} />
      );
    case 'money':
      return <Money panel={panel} />;
    case 'system':
      return <System panel={panel} />;
  }
}
