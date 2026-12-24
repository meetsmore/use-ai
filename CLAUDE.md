# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

`use-ai` is a TypeScript monorepo for building AI-powered React applications. It enables React components to expose tools (functions) to Claude AI via a Socket.IO server, allowing users to control UI through natural language.

**Key Innovation**: Tools execute client-side where app state lives. Server coordinates between Claude API and client tools.

**Monorepo Structure:**
- `packages/core/` - AG-UI protocol types and events
- `packages/client/` - React hooks (`useAI`)
- `packages/server/` - Socket.IO server with plugin support
- `apps/example/` - Example todo app

## Development Commands

**Never use `bun test` to run tests, always `bun run test`**.

```bash
# Setup
bun install
export ANTHROPIC_API_KEY=...

# Development
bun run dev                    # Example app (3000), server (8081), example MCP server (3002)

# Building
bun run build                  # All packages

# Testing
bun run test                   # Unit tests
bun run test:e2e               # E2E tests (requires ANTHROPIC_API_KEY)
bun run test:e2e:ui            # Interactive E2E UI
bun run test:e2e:mock          # E2E tests against the mock agent (no key, no paid calls; CI runs these)

# Single test file
bun run test packages/server/src/agents/AISDKAgent.test.ts
cd apps/example && bunx playwright test test/chat-history.e2e.test.ts

# Utilities
bun run kill                   # Kill processes on ports 3000, 3002, 8081
```

### Environment Variables

**Server:**
- `ANTHROPIC_API_KEY` (required)
- `ANTHROPIC_WORKSPACE_ID` (required for an identity-linked key): sent as the `anthropic-workspace-id` header
- `LOG_FORMAT` (optional): `pretty` (default) or `json`
- `LOG_LLM_CONTENT` (optional): `true` to also log user prompts, AI responses and tool results (off by default)
- `ALLOWED_ORIGINS` (optional): comma-separated origins that may connect. Sets `allowedOrigins` on `UseAIServer`. Unset: no Origin check.
- `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` (optional): LLM observability

### WebSocket Protocol

Use `wss://your-domain.com` for secure WebSocket connections. For local development without SSL, use `ws://localhost:8081`.

The client reaches the server through a `UseAITransport`. `SocketIOTransport` is the default. `WebSocketTransport` carries AG-UI events as JSON frames over a plain WebSocket. The server serves one or the other, chosen by `transport: 'socketio' | 'websocket'` (default `socketio`). The framing is documented in `docs/websocket-protocol.md`.

## Core Architecture

### Data Flow

```
1. Components register tools with the provider
2. User sends prompt + tools + component state → Server forwards to Claude API
3. Claude returns tool_use blocks → Server sends tool_call to client
4. Client executes tool + waits for re-render → Sends tool_response back
5. Server sends results to Claude → Claude generates final response
```

### Key Patterns

#### Tool Definition

```typescript
import { defineTool } from '@meetsmore-oss/use-ai-client';
import { z } from 'zod';

const addTodo = defineTool(
  'Add a new todo item to the list',
  z.object({ text: z.string() }),
  (input) => ({ success: true, message: 'Todo added' })
);

// No arguments
const logout = defineTool('Log the user out', () => { /* ... */ });

// Requires user approval (destructive action)
const deleteAccount = defineTool(
  'Delete account permanently',
  () => { /* ... */ },
  { annotations: { destructiveHint: true } }
);
```

#### Component Integration

```typescript
useAI({
  tools: { addTodo, deleteTodo },
  prompt: `Todo List: ${JSON.stringify(todos)}`,  // State AI sees
  suggestions: ['Add a todo to buy groceries'],    // Empty chat suggestions (optional)
  invisible: true,                                  // For non-rendering components (optional)
  id: `Row ${rowIndex}`,                           // For multiple instances (optional)
});
```

**State Management:**
- Component state provided via `prompt` argument (serialized to string)
- Library waits for re-render before sending tool response to get updated state
- Use `invisible: true` for components that don't re-render (e.g., providers)
- Use `id` to differentiate multiple instances (prefixes tool names: `Row 1/updateLabel`)

**Suggestions:**
- Aggregated from all mounted hooks
- Up to 4 randomly selected suggestions shown in empty chat
- Click to send as message

#### Socket.IO Protocol

**Client → Server messages:**
- `run_agent`: User prompt with tools, state, conversation history (chat)
- `tool_result`: Tool execution result
- `abort_run`: Cancel current run. The client has given the run up by then, and drops what the server still sends for it

**Server → Client events:**
- `TEXT_MESSAGE_*`: Streaming text responses
- `TOOL_CALL_*`: Tool execution requests
- `RUN_*`: Lifecycle events (started, finished, error)
- `STATE_SNAPSHOT`: Current app state
- `MESSAGES_SNAPSHOT`: Conversation history

Every event of a run carries `runId` (the server adds it), and the client drops the events of a run that is not the one in flight. `RUN_STARTED` and `RUN_FINISHED` carry `traceId` when the run is traced.

### Plugin Architecture

Server supports plugins for extensibility. All plugins implement `UseAIServerPlugin` interface.

**Built-in Plugin:** `FeedbackPlugin` for user feedback on AI messages (sent to Langfuse).

```typescript
import { UseAIServer, AISDKAgent, FeedbackPlugin } from '@meetsmore-oss/use-ai-server';
import { anthropic } from '@ai-sdk/anthropic';

const server = new UseAIServer({
  agents: { claude: new AISDKAgent({ hooks: { loadConfig: () => ({ model: anthropic('claude-3-5-sonnet-20241022') }) } }) },
  defaultAgent: 'claude',
  plugins: [new FeedbackPlugin()],
});
```

### Agent

**Agent** (`packages/server/src/agents/types.ts`):
- Handles conversational chat with history
- Used by `useAI` hook
- Default: `AISDKAgent` (uses Claude API via AI SDK)

### Chat History

Chat history is saved to localStorage by default (the 20 most recent chats). A custom store implements `ChatRepository` (`packages/client/src/providers/chatRepository/types.ts`).

**Read `docs/chat-lifecycle.md` before changing chat or run handling, and keep it up to date with the change.** It has what is guaranteed, and which object owns what. In short:

- Everything with a lifetime has one owner and ends with it. The objects are in `packages/client/src/providers/chat/` and `providers/connection/`, use no React, and each has tests that do not mount the provider.
- While a chat is open, the chat in memory is the source of truth. A change is shown first and saved in the background; a failed save sets `chat.saveStatus` to `'error'`.
- A message sent while `chat.status` is not `'ready'`, or while another chat is being opened, is rejected (`isMessageNotAdded`). It does not wait.
- `stopRun()` ends the run on the page at once and tells the server with `abort_run`. Nothing waits for the server.
- Every function of `chat` that reaches the app comes from `RepositoryScope.functions`, where one gate rejects it once the scope is closed. A new function goes into that object and needs no check of its own.

```typescript
const { chat } = useAIContext();
// chat.currentId, chat.status, chat.initError, chat.saveStatus,
// chat.create(), chat.load(), chat.delete(), chat.list(), chat.clear(), chat.sendMessage(), chat.retrySave()
```

### Custom UI

The `Composer` and `EmptyState` slots get `connected` (the connection only) and `chatAcceptsMessages` (a chat is open and none is being opened); the built-in ones disable input on either.

Replace default chat UI:
```typescript
<UseAIProvider serverUrl="wss://your-server.com" CustomButton={MyButton} CustomChat={MyChat}>
  <App />
</UseAIProvider>
```

## Observability

Optional Langfuse integration tracks Claude API calls, token usage, tool calls, conversation history, costs, and errors. Enabled automatically when `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set. See `packages/server/src/instrumentation.ts`.

## Security

- **Rate limiting**: Not in the library. Per-user limits belong in a plugin (`beforeRunAuthorized` can abort the run). Unauthenticated traffic: an edge rate rule (AWS WAF rate-based rule, ingress limit). `maxSteps` bounds one run. `X-Forwarded-For` is not read.
- **Origin check**: Optional. `allowedOrigins: string[]` on `UseAIServer` refuses a Socket.IO handshake or WebSocket upgrade with HTTP 403 when the `Origin` header is not in the list, or is missing on a request that is not same-origin. Both transports and both runtimes. Default: no check. A non-browser client can forge `Origin`, so this does not replace auth.
- **Client-only scope**: AI can only see/manipulate what's on the page
- **No backend API access**: V1 intentionally limits security risks
- **destructiveHint**: Tools with `annotations: { destructiveHint: true }` require explicit user approval via UI before execution

Following [Simon Willison's "Lethal Trifecta"](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/) mitigations.

## Testing Strategy

- **Unit tests**: Alongside source files, run with `bun run test`
- **E2E tests**: Located in `apps/example/test/`, use Playwright. Most make real Claude API calls, and CI does not run those. The ones that run against the server's mock agent need no key (`bun run test:e2e:mock`), and CI runs them

E2E tests are preferred for AI features to catch edge cases with real API interactions.

## Common Tasks

### Adding a New Tool
1. Define tool with `defineTool()` in component
2. Add to `useAI` hook's `tools` object
3. Update component state in `prompt` argument
4. Write unit + E2E tests

### Adding a New Feature
1. Update TypeScript types
2. Implement client-side changes first
3. Update server if needed (rare)
4. Add tests
5. Build packages: `bun run build`
6. Verify in example app

### Debugging Socket.IO Issues
1. Check server logs (`LOG_FORMAT=pretty`)
2. Check browser console
3. Verify WebSocket upgrade in DevTools Network tab
4. Use Socket.IO debug mode: `localStorage.debug = '*'`

### Debugging AI Behavior
1. Check `prompt` being sent (component state)
2. Verify tool descriptions are clear
3. Check if multi-tool use is causing unexpected behavior
4. Review conversation history in server logs
5. Write E2E test to reproduce consistently

## Implementation Details

### Connection Management
- One connection per `serverUrl`, held by the provider and shared by every `useAI` hook
- Automatic reconnection with exponential backoff
- Provider monitors connection status

### Error Handling
- Tool execution errors sent back to Claude as `tool_result`
- Zod validation errors propagate as tool execution errors
- Server errors sent as `error` messages to client

### Build System
- Bun bundles code → TypeScript generates type declarations → ESM output
- Strict TypeScript mode enabled
- Never use `any` type unless unavoidable

### File Naming
- React components: PascalCase (`UseAIFloatingButton.tsx`)
- Utilities/hooks: camelCase (`defineTool.ts`, `useAI.ts`)

## Extensibility

### Creating Custom Agents

Implement `Agent` interface (see `packages/server/src/agents/types.ts`). Must emit AG-UI protocol events (`RUN_STARTED`, `TEXT_MESSAGE_*`, `TOOL_CALL_*`, `RUN_FINISHED`/`RUN_ERROR`).

### Creating Custom Plugins

Implement `UseAIServerPlugin` interface (see `packages/server/src/plugins/types.ts`). Register message handlers and optional lifecycle hooks.

## Deployment

Server designed for Kubernetes deployment:
- In-memory state only (Socket.IO sessions)
- Can be horizontally scaled (requires sticky sessions or Redis adapter)
- Shared across multiple applications
- Requires only `ANTHROPIC_API_KEY` environment variable

## Known Limitations (V1)

- The server keeps no conversation history: the client sends it with each run
- No authentication/authorization built-in
- No built-in rate limiting (use plugins and an edge rule)
- Clustering requires sticky sessions or Redis adapter
