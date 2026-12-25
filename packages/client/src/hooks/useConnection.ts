import { useCallback, useRef, useReducer, useState, useEffect } from 'react';
import { Connection, type ConnectionHost, type ConnectionState } from '../providers/connection/connection';
import type { UseAITransport } from '../transport/types';

export interface UseConnectionReturn {
  /** What this render shows: the state of the connection of this render's server URL. */
  state: ConnectionState;
  /** The connection of this render. */
  connection: Connection;
  /**
   * The connection in use, for what does not belong to a render: a send, a tool result,
   * feedback. `null` before the first commit and after the component unmounted.
   */
  getConnection: () => Connection | null;
}

/**
 * Keeps the {@link Connection} to the current server, and renders again when what it shows
 * changes. This hook is the one place that ties a connection to React.
 *
 * There is one path, as in `useRepositoryScope`: a connection is made in the render that
 * first sees it is needed (the first one, one with another server URL, one after the
 * connection was closed), opened when that render is committed, and closed when the next one
 * takes its place or the component unmounts. A closed connection is never used again. It is
 * kept while a Suspense boundary hides the component: React leaves passive effects alone
 * then, so the socket is not dropped and opened again.
 *
 * Call it after `useRepositoryScope` in the same component. On unmount the scope must be
 * closed first, so that a run that ends with its scope is still told to the server
 * (`abort_run`) on a connection that is open. The scope closes in a layout effect and the
 * connection in a passive one. React 17 and later clean up passive effects after layout
 * effects. React 16 cleans up both kinds together when a component unmounts, in the order
 * the hooks are called, so there the order of the two calls is what puts the scope first.
 *
 * @param target - The server URL, or a transport. A connection is replaced when the URL is
 *   another one, not when the transport object is: an inline transport does not reconnect on
 *   every render.
 * @param host - Read once: pass the same object on every render.
 */
export function useConnection(target: string | UseAITransport, host: ConnectionHost): UseConnectionReturn {
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);

  const hostRef = useRef(host);
  const url = typeof target === 'string' ? target : target.url;

  // Made during render, which may be thrown away: making a connection opens nothing.
  const make = () => new Connection(target, hostRef.current);
  let [connection, setConnection] = useState(make);
  if (connection.url !== url || connection.closed) {
    connection = make();
    setConnection(connection);
  }

  /** The connection the page uses now: the one of the last commit. `null` when there is none. */
  const connectionRef = useRef<Connection | null>(null);

  // A passive effect, called after the scope's: see the order above.
  useEffect(() => {
    if (connection.closed) {
      // The effect runs again for a connection its cleanup closed (React StrictMode does
      // that after the first mount): the next render makes another.
      renderAgain();
      return;
    }
    connectionRef.current = connection;
    const stopListening = connection.subscribe(renderAgain);
    connection.start();
    return () => {
      stopListening();
      connectionRef.current = null;
      connection.close();
    };
  }, [connection]);

  const getConnection = useCallback(() => connectionRef.current, []);

  return { state: connection.state, connection, getConnection };
}
