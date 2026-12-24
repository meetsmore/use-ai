import { useCallback, useRef, useReducer, useState, useLayoutEffect } from 'react';
import type { ChatRepository } from '../providers/chatRepository/types';
import { RepositoryScope, type RepositoryScopeFunctions, type RepositoryScopeHost, type RepositoryScopeState } from '../providers/chat/repositoryScope';
import type { ModifiedToolArgs } from '../providers/chat/runToolCalls';

export interface UseRepositoryScopeReturn {
  /** What this render shows: the state of the scope of this render's `repository`. */
  state: RepositoryScopeState;
  /** The functions of this render's scope. The same object while it is the same scope. */
  chats: RepositoryScopeFunctions;
  /**
   * A number for the scope of this render: another one for each scope that is made. A
   * component keyed by it starts again when the repository changes.
   */
  scopeKey: number;
  /**
   * The scope in use, for what does not belong to a render: the events of the connection,
   * the stop button, the answers to approvals. `null` before the first commit and after
   * the component unmounted.
   */
  getScope: () => RepositoryScope | null;
  /** The user stops the run in flight. Does nothing without one. */
  stopRun: () => void;
  /** Approves the approvals that wait for the user. */
  approveAll: () => Promise<void>;
  /** As `approveAll`, with edited arguments. */
  approveWithArgs: (modifiedArgs: ModifiedToolArgs) => Promise<void>;
  /** Rejects the approvals that wait for the user. */
  rejectAll: (reason?: string) => void;
  /** Whether a client tool is executing now. */
  isToolExecuting: () => boolean;
}

/** How many scopes were made. Each gets the next number as its key. */
let scopeCount = 0;

/**
 * Keeps the {@link RepositoryScope} of the current `repository`, and renders again when what it
 * shows changes. Everything about chats and runs is in the scope; this hook is the one
 * place that ties it to React.
 *
 * There is one path, for the first mount, for a repository that became another instance,
 * and for a scope that was closed: a scope is made in the render that first sees it is
 * needed, started when that render is committed, and closed when the next one takes its
 * place or the component's layout effects are cleaned up (it unmounts, or a Suspense
 * boundary hides it). A closed scope is never used again. A render reads the scope of its
 * own repository, so it shows nothing of the one before. Nothing of a scope is cleared here.
 *
 * One case makes the scope in the effect: React ran the cleanup and then the effect again
 * for the same scope (StrictMode, a Suspense boundary that shows the component again). The
 * functions the closed scope handed out are then answered by the new one.
 *
 * `host` is read once: pass the same object on every render.
 */
export function useRepositoryScope(repository: ChatRepository, host: RepositoryScopeHost): UseRepositoryScopeReturn {
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);

  const hostRef = useRef(host);

  // Made during render, which may be thrown away: making a scope asks nothing of the
  // repository. It is started and closed in the effect below.
  const make = () => ({ scope: new RepositoryScope(repository, hostRef.current), key: ++scopeCount });
  let [made, setMade] = useState(make);
  if (made.scope.repository !== repository || made.scope.closed) {
    made = make();
    setMade(made);
  }
  const { scope, key } = made;

  /** The scope the page uses now: the one of the last commit. `null` when there is none. */
  const scopeRef = useRef<RepositoryScope | null>(null);

  // A layout effect, so the previous scope is closed before the browser paints.
  useLayoutEffect(() => {
    if (scope.closed) {
      // The effect runs again for a scope its cleanup closed: React StrictMode does that
      // after the first mount, and a Suspense boundary that shows the component again.
      // Another scope is made here, not in the next render: the effects of the children
      // run again before that render, with the functions of the closed scope. Those are
      // answered by the new one from now on (`RepositoryScope.replacedBy`). The next render
      // has it, before the browser paints, and this effect starts it.
      const next = make();
      scope.replacedBy(next.scope);
      setMade(next);
      return;
    }
    scopeRef.current = scope;
    const stopListening = scope.subscribe(renderAgain);
    scope.start();
    return () => {
      stopListening();
      scopeRef.current = null;
      scope.close();
    };
  }, [scope]);

  const getScope = useCallback(() => scopeRef.current, []);
  const stopRun = useCallback(() => scopeRef.current?.stopRun(), []);
  const approveAll = useCallback(async () => scopeRef.current?.approveAll(), []);
  const approveWithArgs = useCallback(async (modifiedArgs: ModifiedToolArgs) => scopeRef.current?.approveWithArgs(modifiedArgs), []);
  const rejectAll = useCallback((reason?: string) => scopeRef.current?.rejectAll(reason), []);
  const isToolExecuting = useCallback(() => scopeRef.current?.isToolExecuting() ?? false, []);

  return {
    state: scope.state,
    chats: scope.functions,
    scopeKey: key,
    getScope,
    stopRun,
    approveAll,
    approveWithArgs,
    rejectAll,
    isToolExecuting,
  };
}
