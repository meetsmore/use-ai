import React, { useMemo, useState } from 'react';
import { UseAIProvider, UseAIChat, useAIContext } from '@meetsmore-oss/use-ai-client';
import type {
  Chat,
  ChatRepository,
  ListChatsOptions,
} from '@meetsmore-oss/use-ai-client';
import { CollapsibleCode } from '../components/CollapsibleCode';
import { docStyles } from '../styles/docStyles';

const SETTINGS_KEY = 'demo-remote:settings';
const ACCOUNTS = ['alice', 'bob'] as const;
type Account = (typeof ACCOUNTS)[number];

interface RemoteSettings {
  /** How long every call to the simulated API takes. */
  delayMs: number;
  /** Whether saving a chat fails. */
  failSaves: boolean;
  /** Whether listing and loading chats fail. */
  failLoads: boolean;
  /** Which chat the provider starts with. Read when the page loads and when the account changes. */
  initialChat: 'latest' | 'new';
}

function readSettings(): RemoteSettings {
  const defaults: RemoteSettings = { delayMs: 300, failSaves: false, failLoads: false, initialChat: 'latest' };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') };
  } catch {
    return defaults;
  }
}

// Read by the repositories on every call, so a change applies to the next call.
const settings: RemoteSettings = readSettings();

function updateSettings(change: Partial<RemoteSettings>): void {
  Object.assign(settings, change);
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

/**
 * A chat repository that behaves like one backed by an API: every call takes time, and a save
 * can fail.
 *
 * The chats of an account are kept in localStorage under `demo-remote:<account>`, so they
 * survive a reload, as they would on a server.
 */
class SimulatedRemoteChatRepository implements ChatRepository {
  constructor(private readonly account: Account) {}

  private get key(): string {
    return `demo-remote:${this.account}`;
  }

  private read(): Record<string, Chat> {
    const chats: Record<string, Chat> = JSON.parse(localStorage.getItem(this.key) ?? '{}');
    for (const chat of Object.values(chats)) {
      chat.createdAt = new Date(chat.createdAt);
      chat.updatedAt = new Date(chat.updatedAt);
      chat.messages = chat.messages.map(message => ({ ...message, createdAt: new Date(message.createdAt) }));
    }
    return chats;
  }

  private write(chats: Record<string, Chat>): void {
    localStorage.setItem(this.key, JSON.stringify(chats));
  }

  private wait(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, settings.delayMs));
  }

  async loadChat(id: string): Promise<Chat | null> {
    await this.wait();
    if (settings.failLoads) {
      throw new Error('Simulated API: the chat could not be loaded');
    }
    return this.read()[id] ?? null;
  }

  async saveChat(chat: Chat): Promise<void> {
    // The request body is fixed when the request is sent.
    const body: Chat = JSON.parse(JSON.stringify(chat));
    await this.wait();
    if (settings.failSaves) {
      throw new Error('Simulated API: the save failed');
    }
    const chats = this.read();
    chats[chat.id] = { ...body, updatedAt: new Date() };
    this.write(chats);
  }

  async deleteChat(id: string): Promise<void> {
    await this.wait();
    const chats = this.read();
    delete chats[id];
    this.write(chats);
  }

  async listChats(options?: ListChatsOptions): Promise<Array<Omit<Chat, 'messages'>>> {
    await this.wait();
    if (settings.failLoads) {
      throw new Error('Simulated API: the chats could not be listed');
    }
    const { limit, offset = 0 } = options ?? {};
    return Object.values(this.read())
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(offset, limit ? offset + limit : undefined)
      .map(({ messages: _messages, ...rest }) => rest);
  }

  async deleteAll(): Promise<void> {
    await this.wait();
    this.write({});
  }
}

/** Shows the chat's state and sends messages without a click in the chat panel. */
function ChatState() {
  const { chat, connected } = useAIContext();

  // Sent from a timer, so React has not rendered again since chat.create() returned.
  const createThenSend = async () => {
    await chat.create({ metadata: { source: 'remote-storage-page' } });
    setTimeout(() => {
      void chat.sendMessage('reply with the single word created', { openChat: false });
    }, 0);
  };

  return (
    <div style={styles.state}>
      <div>Connected: <strong data-testid="remote-connected">{String(connected)}</strong></div>
      <div>chat.status: <strong data-testid="remote-chat-status">{chat.status}</strong></div>
      <div>chat.saveStatus: <strong data-testid="remote-save-status">{chat.saveStatus}</strong></div>
      <div>chat.currentId: <strong data-testid="remote-current-id">{chat.currentId ?? '(none)'}</strong></div>
      <div style={styles.buttons}>
        <button
          data-testid="remote-send-now"
          style={styles.button}
          onClick={() => void chat.sendMessage('reply with the single word early', { openChat: false })}
        >
          Send now
        </button>
        <button data-testid="remote-create-then-send" style={styles.button} onClick={() => void createThenSend()}>
          New chat, then send from a timer
        </button>
        <button
          data-testid="remote-update-metadata"
          style={styles.button}
          onClick={() => void chat.updateMetadata({ reviewed: true }).catch(() => {})}
        >
          Update metadata
        </button>
        <button data-testid="remote-retry-save" style={styles.button} onClick={chat.retrySave}>
          Retry save
        </button>
      </div>
    </div>
  );
}

export default function RemoteStoragePage() {
  const [account, setAccount] = useState<Account>('alice');
  const [delayMs, setDelayMs] = useState(settings.delayMs);
  const [failSaves, setFailSaves] = useState(settings.failSaves);
  const [failLoads, setFailLoads] = useState(settings.failLoads);
  const [initialChat, setInitialChat] = useState(settings.initialChat);

  // One instance per account. A new instance tells the provider to start again with it.
  const repository = useMemo(() => new SimulatedRemoteChatRepository(account), [account]);

  return (
    <div style={docStyles.container}>
      <h1 style={docStyles.title}>Remote Chat Storage</h1>

      <div style={docStyles.infoCard}>
        <h2 style={docStyles.subtitle}>About</h2>
        <p style={docStyles.text}>
          A <code style={docStyles.code}>ChatRepository</code> backed by an API is slow and can fail. While a
          chat is open, the chat in memory is the source of truth: a message or an answer is shown first
          and saved in the background, one write at a time. When a save fails, the chat stays on screen
          and a notice with a retry button appears. Changing the repository (here, the account) restarts
          the chat without remounting the page.
        </p>
      </div>

      <div style={docStyles.definitionCard}>
        <h2 style={docStyles.subtitle}>Usage</h2>
        <CollapsibleCode>
{`// One repository per signed-in user. A new instance restarts the chat.
const repository = useMemo(() => new ApiChatRepository(userId), [userId]);

<UseAIProvider serverUrl="..." chatRepository={repository} initialChat="latest">
  <App />
</UseAIProvider>

const { chat } = useAIContext();
chat.status;      // 'initializing' | 'ready' | 'error'
chat.saveStatus;  // 'saved' | 'saving' | 'error'
chat.retrySave(); // after a failed save`}
        </CollapsibleCode>
      </div>

      <div style={docStyles.demoCard}>
        <h2 style={docStyles.subtitle}>Interactive Demo</h2>

        <div style={styles.controls}>
          <div>
            Account:{' '}
            {ACCOUNTS.map(name => (
              <button
                key={name}
                data-testid={`remote-account-${name}`}
                style={{ ...styles.button, fontWeight: account === name ? 700 : 400 }}
                onClick={() => setAccount(name)}
              >
                {name}
              </button>
            ))}
          </div>
          <label>
            API delay (ms):{' '}
            <input
              data-testid="remote-delay"
              type="number"
              value={delayMs}
              style={styles.number}
              onChange={(event) => {
                const value = Math.max(0, Number(event.target.value) || 0);
                setDelayMs(value);
                updateSettings({ delayMs: value });
              }}
            />
          </label>
          <label>
            <input
              data-testid="remote-fail-saves"
              type="checkbox"
              checked={failSaves}
              onChange={(event) => {
                setFailSaves(event.target.checked);
                updateSettings({ failSaves: event.target.checked });
              }}
            />{' '}
            Saves fail
          </label>
          <label>
            <input
              data-testid="remote-fail-loads"
              type="checkbox"
              checked={failLoads}
              onChange={(event) => {
                setFailLoads(event.target.checked);
                updateSettings({ failLoads: event.target.checked });
              }}
            />{' '}
            Loads fail
          </label>
          <label>
            Start with:{' '}
            <select
              data-testid="remote-initial-chat"
              value={initialChat}
              onChange={(event) => {
                const value = event.target.value === 'new' ? 'new' : 'latest';
                setInitialChat(value);
                updateSettings({ initialChat: value });
              }}
            >
              <option value="latest">the latest chat</option>
              <option value="new">a new chat</option>
            </select>
          </label>
        </div>

        <UseAIProvider
          serverUrl="ws://localhost:8081"
          renderChat={false}
          chatRepository={repository}
          initialChat={initialChat}
        >
          <ChatState />
          {/* Not controlled by React state: a remount of the provider's children would empty it. */}
          <input data-testid="remote-notes" placeholder="Notes (kept when the account changes)" style={styles.notes} />
          <div style={styles.chat} data-testid="remote-chat">
            <UseAIChat />
          </div>
        </UseAIProvider>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  controls: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '16px',
    marginBottom: '12px',
    fontSize: '14px',
  },
  state: {
    padding: '12px',
    marginBottom: '12px',
    background: '#f9fafb',
    borderRadius: '6px',
    fontSize: '13px',
    fontFamily: 'monospace',
  },
  buttons: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '8px',
    marginTop: '8px',
  },
  button: {
    padding: '4px 10px',
    marginRight: '4px',
    background: '#fff',
    border: '1px solid #d1d5db',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '13px',
  },
  number: {
    width: '80px',
  },
  notes: {
    width: '100%',
    boxSizing: 'border-box',
    padding: '8px',
    marginBottom: '12px',
    border: '1px solid #d1d5db',
    borderRadius: '6px',
  },
  chat: {
    height: '480px',
    border: '1px solid #e5e7eb',
    borderRadius: '8px',
    overflow: 'hidden',
  },
};
