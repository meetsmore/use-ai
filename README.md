# @use-ai

[![CI](https://github.com/meetsmore/use-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/meetsmore/use-ai/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@meetsmore-oss/use-ai-client)](https://www.npmjs.com/package/@meetsmore-oss/use-ai-client)
[![npm](https://img.shields.io/npm/v/@meetsmore-oss/use-ai-server)](https://www.npmjs.com/package/@meetsmore-oss/use-ai-server)
[![Docker](https://img.shields.io/badge/Docker-ghcr.io%2Fmeetsmore%2Fuse--ai--server-blue?logo=docker)](https://github.com/meetsmore/use-ai/pkgs/container/use-ai-server)
[![License: BUSL-1.1](https://img.shields.io/badge/License-BUSL--1.1-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

<img width="420" height="420" alt="image" src="https://github.com/user-attachments/assets/87aea2e3-9680-4164-a92b-e2554d8e2e3b" />

A React client/framework for easily enabling AI to control your users frontend.

### [Demo video](https://github.com/user-attachments/assets/a0dd44e7-a64a-4106-afe2-49e5c8a1cbb4)

## Table of Contents

- [Overview](#overview)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Example](#example)
- [How it works](#how-it-works)
- [Why?](#why)
- [📦 Structure](#-structure)
- [Features](#features)
  - [General](#general)
    - [AG-UI Protocol](#ag-ui-protocol)
    - [Transports](#transports)
  - [Client](#client)
    - [`useAI` hook](#useai-hook)
    - [`UseAIProvider`](#useaiprovider)
    - [Component State via `prompt`](#component-state-via-prompt)
    - [Returning results of a tool to the AI](#returning-results-of-a-tool-to-the-ai)
    - [Tool Definition with Zod safety](#tool-definition-with-zod-safety)
    - [MultiTool Use](#multitool-use)
    - [Multiple Components of the same type](#multiple-components-of-the-same-type)
    - [Invisible (`Provider`) components](#invisible-provider-components)
    - [Suggestions](#suggestions)
    - [Destructive Tool Approval](#destructive-tool-approval)
    - [Chat History](#chat-history)
    - [Chat Metadata](#chat-metadata)
    - [Programmatic Chat Control](#programmatic-chat-control)
    - [Error Code Mapping](#error-code-mapping)
    - [Using the AI directly (without chat UI)](#using-the-ai-directly-without-chat-ui)
    - [Custom UI](#custom-ui)
    - [Slash Commands](#slash-commands)
    - [File Upload](#file-upload)
    - [File Transformers](#file-transformers)
    - [Multimodal Support](#multimodal-support)
    - [Theme Customization](#theme-customization)
    - [Internationalization](#internationalization)
    - [Multi-agent Support](#multi-agent-support)
    - [Debug Logs](#debug-logs)
  - [Server](#server)
    - ['Batteries included' server](#batteries-included-server)
    - [`UseAIServer`](#useaiserver)
    - [External MCPs](#external-mcps)
    - [Rate Limiting](#rate-limiting)
    - [Langfuse](#langfuse)
    - [Feedback](#feedback)
  - [Plugins](#plugins)
- [Skills](#skills)

## Overview

<img width="1137" height="817" alt="image" src="https://github.com/user-attachments/assets/e8dd5176-cca0-4104-9342-a6dea914f0f8" />

**TodoList.tsx**
```typescript
export default function TodoList() {
  const { todos, addTodo, deleteTodo, toggleTodo } = useTodoLogic();

  const { ref } = useAI({
    tools: { addTodo, deleteTodo, toggleTodo },
    prompt: `Todo List: ${JSON.stringify(todos)}`,
  });
}
```

**index.tsx**
```typescript
root.render(
  <UseAIProvider serverUrl="ws://localhost:8081">
    <App />
  </UseAIProvider>
);
```

1. Components call `useAI` to declare their tools and state (`prompt`) to `use-ai`.
2. `UseAIProvider` provides a floating-action-button chat UI and aggregates `useAI` tools + prompts from all child components.
3. `@meetsmore-oss/use-ai-server` acts as a co-ordinator between your frontend and an LLM.
4. ✨ The LLM can now call your `tools` functions in the frontend as MCPs.

## Installation

### Frontend

```bash
bun add @meetsmore-oss/use-ai-client
```

### Server

The `use-ai` server coordinates between your frontend and AI providers. Choose one of the following methods:

#### Option 1: Docker (Recommended)

**Using `docker run`:**

```bash
docker run -d \
  --name use-ai-server \
  -p 8081:8081 \
  -e ANTHROPIC_API_KEY=your-api-key \
  -e CORS_ORIGIN='*' \
  ghcr.io/meetsmore/use-ai-server:latest
```

**Using `docker-compose`:**

Create a `docker-compose.yml` file:

```yaml
services:
  use-ai-server:
    image: ghcr.io/meetsmore/use-ai-server:latest
    ports:
      - "8081:8081"
    environment:
      # Required: At least one AI provider
      - ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY}
      # - OPENAI_API_KEY=${OPENAI_API_KEY}

      # Optional: Model selection
      # - ANTHROPIC_MODEL=claude-opus-5
      # - OPENAI_MODEL=gpt-4-turbo

      # Optional: Server configuration
      # - PORT=8081
      # - LOG_FORMAT=json

      # CORS: Set to '*' for local dev, or your frontend URL for production
      - CORS_ORIGIN=*

      # Optional: Langfuse observability
      # - LANGFUSE_PUBLIC_KEY=pk-lf-xxx
      # - LANGFUSE_SECRET_KEY=sk-lf-xxx
    restart: unless-stopped
```

Then run:

```bash
docker-compose up -d
```

#### Option 2: As a Library

If you want to integrate the server into your existing application:

```bash
bun add @meetsmore-oss/use-ai-server
```

See [Server > UseAIServer](#useaiserver) for programmatic usage.

## Quick Start

Define your component, and call `useAI` with some tools.

```typescript
function MyTextbox() {
  const [text, setText] = useState()

  useAI({
    tools: {
      setText: defineTool(
        'Set the text of the textbox.',             // description of the tool
        z.object({                                  // zod schema for declaring inputs
          text: z.string().describe('The new text')
        }),
        (input) => {                                // the tool callback to run
          setText(input)                            // <-- your function
          return { success: true }                  // result to send back to the LLM
        }
      )
    },
    prompt: `The textbox text is ${text}`           // The state of the component in text form, for the LLM. 
  })

  return (
    <p>{{text}}</p>
  )
}

export default function App() {
  return (
    <UseAIProvider serverUrl="ws://localhost:8081">
      <MyTextbox/>
    </UseAIProvider>
  )
}
```

Run the server (see [Installation > Server](#server) for more options):

```bash
docker run -d -p 8081:8081 -e ANTHROPIC_API_KEY='your-api-key' -e CORS_ORIGIN='*' ghcr.io/meetsmore/use-ai-server:latest
```

Start your frontend:

```bash
bun dev
```

## Example

If you just want to play with a working example:

```bash
export ANTHROPIC_API_KEY='xxxxx-your-anthropic-api-key-here-xxxxxx'
git clone git@github.com:meetsmore/use-ai.git
bun install
bun dev
```

Visit http://localhost:3000 to see some examples of `use-ai` in action.
The example app code is in `apps/example`.

## How it works

![architecture diagram](assets/architecture.png)

1. [client] `useAI` calls provide javascript functions with metadata to be used as tools.
2. [client] `UseAIProvider` collects all mounted components with `useAI` hooks and sends their tools to a `UseAIServer`.
3. [server] `UseAIServer` co-ordinates between the clientside and the LLM, providing the clientside tools as MCP tools to the LLM.
4. [LLM] The LLM agent runs and invokes clientside tools if needed.
5. [server] The server requests the clientside invoke the clientside tool with the desired arguments from the LLM.
6. [client] The client invokes the requested function with its arguments.

## Why?

You can get a large amount of power from `use-ai`, even by only implementing a handful of tools.
This is partly because `use-ai` supports **MultiTool calls**, so the LLM can ask to batch execute tools in one generation step, which the frontend can then do all at once.

For example, with our todo list example:

```typescript
export default function TodoList() {
  const { todos, addTodo, deleteTodo, toggleTodo } = useTodoLogic();

  const { ref } = useAI({
    tools: { addTodo, deleteTodo, toggleTodo },
    prompt: `Todo List: ${JSON.stringify(todos)}`,
  });
}
```

We can already achieve the following in one shot:

- 'Add a shopping list to bake a new york cheesecake'.
- 'I already have all the sweet ingredients, check them off.'

Even with only **add**, **delete**, and **toggle**, you can already unlock quite a lot of power.

Because the tools are all clientside, we don't need to worry about auth for the MCP tools, because we are only doing things that the clientside application can already do (as we're invoking clientside code).

## 📦 Structure

```bash
├── apps
│   ├── example                  # example app
│   ├── example-nest-mcp-server  # NestJS MCP server example
│   └── use-ai-server-app        # standalone server with dynamic config
├── packages
│   ├── client                   # frontend React library
│   ├── core                     # shared types
│   └── server                   # backend server library
```

# Features

## General

### AG-UI Protocol

`@use-ai` partially implements the [AG-UI protocol](https://docs.ag-ui.com/introduction) for communication between `@meetsmore-oss/use-ai-client` and `@meetsmore-oss/use-ai-server`.

Not all aspects of AG-UI protocol are implemented now, but it feel free to open a PR to add any parts of the protocol you need.

There are some minor extensions to the protocol:

**Events**:
- Every event of a run carries `runId`, the id the client sent in `run_agent`. The server adds it, whatever the agent emits.
- `RUN_STARTED` and `RUN_FINISHED` carry `traceId` when the run is traced: the agent emits it. The page has it from the start, so the answer of a run the user stopped can get feedback too. `runId` is the run's id on every event and is never a trace ID.

**Message Types**:
- `message_feedback`: Sends user feedback on an AI message (see 'Feedback').
- `tool_approval_response`: Sends the user's answer to a tool approval request.

### Transports

The client reaches the server through a `UseAITransport`. Two transports ship with the library.

| Transport            | Wire                                              | Bundled server setting   |
| -------------------- | ------------------------------------------------- | ------------------------ |
| `SocketIOTransport`  | Socket.IO, over polling and WebSocket             | `transport: 'socketio'`  |
| `WebSocketTransport` | AG-UI events as JSON text, over a plain WebSocket | `transport: 'websocket'` |

Give `UseAIProvider` either `serverUrl` or `transport`. `serverUrl` builds a `SocketIOTransport`, so nothing changes if you use the bundled server with its defaults.

Pass `WebSocketTransport` to reach a server that does not serve Socket.IO. Such a server does not have to be Node. It must accept a WebSocket connection. It must then exchange the documented frames.

```tsx
import { UseAIProvider, WebSocketTransport } from '@meetsmore-oss/use-ai-client';

root.render(
  <UseAIProvider transport={new WebSocketTransport('wss://your-server.com')}>
    <App />
  </UseAIProvider>
);
```

The bundled server serves one transport. Set `transport: 'websocket'` on `UseAIServer`, or `TRANSPORT=websocket` on the Docker image, to serve a plain WebSocket at `/` instead of Socket.IO.

To carry the same messages over something else, implement `UseAITransport` yourself. It opens and closes a connection, sends client messages, and delivers AG-UI events.

See [docs/websocket-protocol.md](docs/websocket-protocol.md) for the frames, the turn sequence, and the reconnection behaviour.

## Client

### `useAI` hook

The fundamental building block for adding AI capabilities to any React component:

```tsx
import { useAI, defineTool } from '@meetsmore-oss/use-ai-client';
import { z } from 'zod';

function TodoList() {
  const [todos, setTodos] = useState<Todo[]>([]);

  // Define a tool the AI can call
  const addTodo = defineTool(
    'Add a new todo item to the list',
    z.object({
      text: z.string().describe('The text content of the todo item'),
    }),
    (input) => {
      const newTodo = {
        id: Date.now(),
        text: input.text.trim(),
        completed: false,
      };
      setTodos(prev => [...prev, newTodo]);
      return { success: true, message: `Added todo: "${input.text}"` };
    }
  );

  // Register tools and provide current state to AI
  useAI({
    tools: { addTodo },
    prompt: `Current todos: ${JSON.stringify(todos)}`
  });

  return (/* your UI */);
}
```

### `UseAIProvider`

```tsx
import { UseAIProvider } from '@meetsmore-oss/use-ai-client';

root.render(
  <UseAIProvider
    serverUrl="wss://your-server.com"
    systemPrompt="Be concise and friendly in your responses."
    renderChat={true}  // set false to disable built-in chat UI
  >
    <App />
  </UseAIProvider>
);
```

Pass `transport` instead of `serverUrl` to reach a server over something other than Socket.IO. See [Transports](#transports).

### Component State via `prompt`

When you call `useAI`, you can provide a prompt that is used to tell the LLM the state of the component in a text-friendly way.

```tsx
  useAI({
    // tools are optional, maybe you only want to expose state to the AI!
    prompt: `Current todos: ${JSON.stringify(todos)}`
  });
```

If `tools` or `prompt` change, they will cause `useAI` to be re-rendered, so the LLM will always have the latest state whenever you invoke it.

### Returning results of a tool to the AI

While `prompt` is good enough to reflect state of a component, your tool call may not update state, or you may trigger side effects.

`useAI` tools can return a result back to the AI:

```tsx
useAI({
  tools: {
    sendEmail: defineTool(
      `Send an email on behalf of the user.`,
      z.object({
        to: z.string().describe('The address to send the email to.')
        body: z.string().describe('The email content.')
      }),
      (input) => {
        sendEmail(input.to, input.body);
        return {
          success: true,
          message: `Email was sent to ${input.to}.`,
          body: input.body
        };
      }
    ),
  }
})
```

### Tool Definition with Zod safety

When you use `defineTool`, zod schemas are used to define the input arguments for the tool.
These are used for validation (to ensure the LLM didn't generate nonsense for your arguments).
The types of the callback function are also matched against the types of the zod schema, so you will get TypeScript errors if they don't match.

### MultiTool Use

LLMs can invoke multiple tools at once (return multiple tool calls in a response).
These are handled in order by `useAI`, but in one batch, which means that you can get bulk-editing functionality just by declaring single-item mutations.

```tsx
useAI({
  tools: { addTodo, deleteTodo },
  prompt: `Todo List: ${JSON.stringify(todos)}`
});
```

User: *"add a shopping list to make tonkotsu ramen"*

The AI automatically calls `addTodo` multiple times for each ingredient, even though you only defined single-item operations.

### Multiple Components of the same type

Use the `id` parameter to differentiate between component instances.

You should use something that the AI can contextually understand, rather than a randomly generated UUID.

```tsx
function ListItem({ rowIndex, label, counter, color }) {
  useAI({
    tools: { updateLabel, incrementCounter, changeColor },
    prompt: `Current state - Label: "${label}", Counter: ${counter}, Color: "${color}"`,
    id: `Row ${rowIndex}`  // AI uses this to target specific rows
  });
}
```

Or use the component's `id` attribute:

```tsx
<ListItem id="Row 1" />  // Automatically used as useAI id
```

### Invisible (`Provider`) components

You may want to expose AI tools from structural components rather than visual ones.
A common use case for this is to provide 'global' tools that are always accessible to the AI on every page, and not bound to a specific component.

You need to tell `useAI` that the component will not re-render when a tool call happens, by providing the `invisible: true` argument.

```tsx
function MyAppRouter() {
  useAI({
    tools: { navigateTo },
    invisible: true  // Don't wait for re-render after tool calls
  });
}
```

Use `enabled: false` to conditionally disable the hook:

```tsx
useAI({
  tools: { addTodo },
  prompt: `Todos: ${JSON.stringify(todos)}`,
  enabled: isLoggedIn  // only register tools when user is logged in
});
```

### Suggestions

If the user opens a brand new chat, it's helpful to give them a call-to-action prompt that they can use, to understand what they can do with your app using AI.

You can do this using the `suggestions` argument of `useAI`:


```tsx
function MyAppRouter() {
  useAI({
    tools: { navigateTo },
    invisible: true  // Don't wait for re-render after tool calls
    suggestions: [
      'Go to my profile page.',
      'Show me the jobs page.'
    ]
  });
}
```

The `UseAIProvider` chat selects 4 random suggestions from all mounted components for display in empty chat pages, users can click them to instantly send them as a message.

### Destructive Tool Approval

For destructive operations (delete, remove, etc.), you can require explicit user approval before the tool executes. This respects the MCP `destructiveHint` annotation to mark tools that need confirmation.

```tsx
const deleteAccount = defineTool(
  'Delete this user\'s account permanently',
  () => { /* deletion logic */ },
  {
    annotations: {
      destructiveHint: true
    }
  }
);
```

When the AI attempts to call a tool marked with `destructiveHint: true`:

1. The tool execution is paused before running
2. An approval dialog appears in the chat UI showing the tool name and arguments
3. The user can click "Allow" to proceed or "Deny" to reject the action
4. If rejected, the AI receives a message that the user denied the action

An approval can only be answered from the chat whose run asked for it:

- Switching to another chat rejects the pending approvals with the reason `The user switched to another chat`, also when the request arrives after the switch. The run then finishes in its own chat. Runtime approvals (`ctx.requestApproval`) resolve to `{ approved: false, reason: 'The user switched to another chat' }`.
- When the run ends without an answer (stopped, failed, disconnected, its chat deleted, or the provider unmounted), the pending approvals are dropped. Approving afterwards runs nothing.

**Batch Approvals:**

When the AI proposes multiple destructive tool calls at once, they are batched together in a single approval dialog:

- Shows the count of pending actions (e.g., "3 actions are waiting for your approval")
- "Allow All" / "Deny All" buttons to handle all at once
- Expandable details section showing each tool with its arguments

**UI Behavior:**

- While approval is pending, the chat input is replaced by the approval dialog
- Users cannot send new messages until they approve or deny the pending actions
- Tool details can be expanded to see the exact arguments being passed

**Example with schema:**

```tsx
const deleteTodo = defineTool(
  'Delete a todo item from the list',
  z.object({
    id: z.number().describe('The ID of the todo to delete'),
  }),
  (input) => {
    setTodos(prev => prev.filter(t => t.id !== input.id));
    return { success: true, message: `Deleted todo ${input.id}` };
  },
  {
    annotations: {
      destructiveHint: true,
      title: 'Deleting Todo'  // Optional: shown in approval dialog
    }
  }
);
```

**Editing arguments before approval:**

A custom `ToolApproval` slot can let the user correct proposed arguments in a form and submit them with approval. `onApproveWithArgs` takes edited arguments keyed by `toolCallId`; calls without an entry keep their proposed arguments. The slot also receives the request's `message` and `metadata` (set by MCP `confirmation_required` responses and runtime approvals).

```tsx
import type { ChatToolApprovalSlotProps } from '@meetsmore-oss/use-ai-client';

function EditableApproval({ approvals, onApprove, onApproveWithArgs, onReject }: ChatToolApprovalSlotProps) {
  const pending = approvals[0];
  const [draft, setDraft] = useState<Record<string, unknown>>();
  const [error, setError] = useState('');
  const canEdit = pending.acceptsModifiedArgs && onApproveWithArgs;
  const approve = async () => {
    if (!canEdit || !draft) {
      onApprove();
      return;
    }
    try {
      await canEdit({ [pending.toolCallId]: draft });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return (
    <div>
      <p>{pending.message}</p>
      {/* Render editable fields when canEdit is set. Initialize them from
          draft ?? pending.toolCallArgs and call setDraft when a field changes. */}
      <button onClick={approve}>Approve</button>
      <button onClick={() => onReject()}>Deny</button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

<UseAIProvider serverUrl="ws://localhost:8081" chatComponents={{ ToolApproval: EditableApproval }}>
```

- Only approvals with `acceptsModifiedArgs: true` take edits. The server sets it on `destructiveHint` approvals and MCP `confirmation_required` approvals. `onApproveWithArgs` returns `Promise<void>`; catch its rejection to report a refused edit. It rejects with an error, and sends nothing, when any edited call lacks it.
- Server tools: `defineServerTool` parses edited arguments with the tool's Zod schema before execution, including async refinements and transforms. The tool receives the parsed value. Hand-written server tools without a Zod schema validate edits against their JSON Schema parameters.
- MCP tools: the edited arguments are validated against the complete input schema the MCP server advertised (`$defs`, `$ref` and `additionalProperties` included), as JSON Schema 2020-12. A draft-07 tuple (`items: [...]`) does not compile under 2020-12, so edits to such a tool are denied.
- Invalid edits do not run the tool; the AI receives an error result that names each failing field.
- MCP `confirmation_required` tools: edited arguments go through phase 1 again. A new `confirmation_required` asks the user again, with the `message`, `metadata` and `additional_columns` phase 1 returns for the edited arguments; any other phase-1 result is returned as the tool result. Phase 2 only runs arguments phase 1 has seen.
- Client tools: the browser runs the tool with the edited arguments, and the tool's Zod schema validates them. Invalid ones return the validation error to the AI.
- Client tools run only with the arguments the user approved. Without edits, the arguments shown in the approval request must equal the arguments of the tool call. If they differ, or the tool names differ, the tool does not run and the AI receives an error result.
- Omitting the edited arguments (`onApprove`, or no entry for a call) behaves exactly as a plain approval.
- Runtime approvals requested with `ctx.requestApproval` do not accept edits: `acceptsModifiedArgs` is unset, and an edited approval that reaches the server is denied rather than run with the original arguments.
- The AI's history keeps the arguments it proposed, followed by the result of the edited call, so return what was actually done in the tool result.
- Upgrade the server before the client. An older server never sets `acceptsModifiedArgs`, so the client refuses every edit instead of having the server drop it.
- Over the wire this is an optional `modifiedArgs` field on the `tool_approval_response` message, honored only when `approved` is `true`. `UseAIClient.sendToolApprovalResponse(toolCallId, approved, reason, modifiedArgs)` sends it outside the chat slots.

### Chat History

By default, there is locally stored chat history for up to 20 chats.

The user can switch between them and resume old chats.

If you wanted to have chats stored on the server, with the users account, you can provide your own `ChatRepository` implementation to do that:

```tsx
import { UseAIProvider } from '@meetsmore-oss/use-ai-client';

// Create the repository once, outside the component or with useMemo.
const chatRepository = new MyChatRepository();

root.render(
  <UseAIProvider
    serverUrl="wss://your-server.com"
    chatRepository={chatRepository} // define your own chat repository for storing history.
  >
    <App />
  </UseAIProvider>
);
```

**New chats.** `ChatRepository` has no method that creates a chat. A new chat (`chat.create()`, the "new chat" button, the chat that replaces a deleted one) is kept in memory with an id from `generateChatId()`. It is not listed, and its metadata is not saved, until its first message: `saveChat` is then called with an id the repository has not seen, and must store it as a new chat.

**Slow or failing repositories.** While a chat is open, the chat in memory is the source of truth and the repository holds a copy. A message, an answer, feedback or a metadata change is shown first and saved in the background. Writes to the same chat run one at a time, in order. If a save fails, the chat stays on screen and the built-in chat shows a notice with a retry button. With your own UI, read the state from the context:

```tsx
const { chat } = useAIContext();

chat.saveStatus; // 'saved' | 'saving' | 'error'
chat.saveError;  // the error of the failed save, or null
chat.retrySave(); // save again; the next change to the chat also saves everything
```

**Which chat to start with.** `initialChat` is `'latest'` (default: the most recently updated chat), `'new'` (a new, empty chat, without reading the repository) or `{ chatId }`. `chat.status` is `'initializing'` until that chat is open, then `'ready'`, or `'error'` when the repository failed. `chat.sendMessage()` does not wait for it: a message sent while `chat.status` is not `'ready'`, or while `chat.load()` is opening another chat, is rejected (`isMessageNotAdded(error)` is true), and is sent again once the chat is open. `sendMessage(text, { newChat: true })` is not affected: it opens its own chat. `chat.create()` and `chat.load()` do not wait either: they open their own chat at once, which ends the initialization, and an error of it, as well. The built-in chat disables its input while no chat takes a message (`chatAcceptsMessages` of the `Composer` and `EmptyState` slots, `init.acceptsMessages` of the chat context; `connected` only says whether the server is reachable), and shows a notice with a retry button when the initialization failed.

```tsx
<UseAIProvider serverUrl="wss://your-server.com" chatRepository={chatRepository} initialChat="new">
```

**Deleting a chat.** `chat.delete(chatId)` takes the chat off the screen at once and ends a run in flight in it. When the displayed chat is deleted, a new chat is displayed in its place at once, and a message sent meanwhile goes to the new chat. When the repository fails, `chat.delete()` rejects and the chat exists again as it was, with what was added to it meanwhile: it is listed and can be loaded again. A run that the delete ended leaves an error message under its message. The chat is not put back on screen: the new chat stays displayed. The built-in chat shows a notice when a chat could not be deleted or opened.

**Changing the repository.** In normal use a provider has one repository from mount to unmount. `chatRepository` can become another instance: that is a way through for a migration or an upgrade (the same user moves from `localStorage` to your server), and a safety net, so a provider that is given a new instance never goes on using the old one quietly. When it changes, everything starts again: the provider drops the open chat, aborts a run in flight, mounts the chat UI again and loads the new repository's chats. The provider's children are not remounted, so their state is kept. Do not create the repository inline in JSX: a new instance on every render restarts the chat on every render.

For another user or another tenant, mount the provider again instead (give `<UseAIProvider>` a `key`, such as the user's id): then the connection, the registered tools and the state of the components under it start again too.

What was not saved by then is lost. The save the previous repository is working on is left to finish; a save that waits behind it, or one that had failed, is dropped. Keep the repository while `chat.saveStatus` is not `'saved'` if the changes matter.

Unmounting the provider ends things the same way: a run in flight is aborted (a client tool at work gets `ctx.signal`), and a function of `chat` that the application kept has no effect afterwards (one that returns a promise rejects).

**One run at a time.** A message sent while an answer is still being generated waits for that run to end, then goes to the chat displayed by then. Every run belongs to one chat: the history that goes to the model is that chat's messages (error messages included, notices such as "generation stopped" left out), and the answer is saved in that chat. A lost connection ends the run.

**Stopping a run.** The stop button, and `stopRun()` from `useAIContext()`, end the run at once: the page does not wait for the server. What the run had answered is saved in its chat with a "generation stopped" notice, and the next message can go out. It also works before the run went to the server (while attachments are processed or `forwardedPropsProvider` runs): the `sendMessage()` of that run then rejects with an error named `AbortError`, and when the message was not in the chat yet the built-in chat puts the text back into the input.

**A send that fails.** `chat.sendMessage()` rejects when the message did not become a run. When the message was not added to the chat (no chat was open or another one was being opened, the connection was down, an attachment failed), the built-in chat puts the text back into the input. When it was already added, the chat gets an error message under it. A chat UI of your own can tell the two apart with `isMessageNotAdded(error)`.

**Upgrading from 3.0.** The chat lifecycle changes above come with these changes:

- The server must be upgraded before the client. The server now puts `runId` on every event of a run and the trace ID of a traced run in `traceId` of `RUN_STARTED` and `RUN_FINISHED`, and the client takes only the events that name the run in flight: an event without `runId`, of another run, or that arrives while no run is in flight is dropped. With an older server no run shows an answer or ends on the page. A page that was loaded before the server was upgraded cannot send feedback on an answer until it is reloaded.
- A custom agent emits the trace ID of a traced run as `traceId` of `RUN_STARTED` and `RUN_FINISHED`, not as `runId`: the server no longer moves it. `ClientSession.finishedRunIds` is `runTraceIds` (feedback is taken for a run from its start), and a run that is not traced adds nothing to it. The answer of a run the user stopped is saved with the run's trace ID and has feedback buttons. On the page, the answer of a run that is not traced is saved without a `traceId` (it was saved with the run id).
- `ChatRepository.createChat` is gone, and so is `LocalStorageChatRepository.createChat()`. A new chat is kept in memory and reaches the repository through `saveChat` with its first message.
- `chat.updateMetadata()` takes no chat id: it changes the chat on screen, and is saved with `saveChat`. `ChatRepository.updateMetadata` is gone, and nothing calls it in a repository that still has it.
- `UseAIClient` keeps no conversation: `messages`, `threadId`, `setThreadId()`, `loadMessages()` and `clearConversation()` are gone. `sendPrompt()` takes the chat and its history; `runMessages` has the messages of the latest run. `onTextMessage()` and `onToolCall()` are gone: `onEvent()` hears every event.
- `useAI()` no longer returns `generate`, `response`, `loading` and `error`, and takes no `onError`. Use `useAIContext().chat.sendMessage()`.
- `chat.create()`, `chat.load()` and `chat.sendMessage()` do not wait for the first chat. A message sent before a chat is open, or while `chat.load()` is opening one, is rejected.
- The `Composer` and `EmptyState` slots get `chatAcceptsMessages`. A slot of your own should disable its input while it is `false`: a message sent then is rejected.
- `ChatPanelProps.onSendMessage` returns a promise that rejects when the message was not sent. A `CustomChat` should catch it (see `isMessageNotAdded`).
- A `CustomChat` is mounted again when `chatRepository` becomes another instance.
- When the chat of a run in flight is deleted or its repository is replaced, or the user stops the run, the run ends at once and the next message goes out without waiting for the server. `useAIContext().abortRun()` is now `stopRun()`: it is what the user does, and it also stops a run that was not sent yet. `UseAIClient.abortRun()` keeps its name, for the instruction to the server: it sends `abort_run` and takes nothing more from the run. The props of the chat panel and of the `Composer` slot follow: `onAbort` is `onStop`, `canAbort` is `canStop`.
- A tool's description and parameters go to the server as they are when a message is sent. Before, the server kept getting the first ones for as long as the tool's name stayed the same.
- When `serverUrl` changes, the provider drops the connection and makes another: `connected` is `false`, and the agents and the feedback buttons of the previous server are gone, from the render that has the new URL. The selected agent stays.
- `UseAIClient` keeps nothing of the page or of the server. Its tools and state are read when it sends: pass `{ tools(), state() }` as the second constructor argument (`ClientPage`); `registerTools()`, `updateState()` and `state` are gone, and `sendToolResponse()` takes no state. The agent comes with each run (`sendPrompt()`'s `target.agent`); `setAgent()`, `selectedAgent` and `currentAgent` are gone. What the server says about itself is handed on: `onServerInfo()` replaces `onAgentsChange()`, `onLangfuseConfigChange()`, `availableAgents` and `defaultAgent`, and `submitFeedback()` does not check that the server takes feedback. `onConnectionStateChange()` reports changes only: it does not call the handler with the current state.
- `useFeedback` is gone. `useAgentSelection` takes the server's agents (`serverAgents`, `defaultAgent`) instead of `clientRef` and `connected`, and `usePromptState` takes only `systemPrompt`. An application uses `useAIContext().agents`.
- `useChatManagement`, `useToolSystem`, `useServerEvents` and `useMessageQueue` are gone, with their `Use…Options` and `Use…Return` types: what they did is no longer made of React hooks. An application uses `UseAIProvider` and `useAIContext()`. The types a chat UI of your own needs are exported: `InitialChat`, `ChatStatus`, `SendMessageOptions`, `RegisterToolsOptions`, `PendingToolApproval`, `ModifiedToolArgs`, `ChatStreamingPart`, `ChatToolCallStatus`, `ExecutingToolDisplay`.
- `clearTransformationCache` is gone, and so is `LocalStorageChatRepository.updateMetadata()`. `processAttachments()` keeps results only in a `cache` that is passed to it; the provider's is dropped with the chat repository.
- Server: a run's thread, tools and state are the run's, not the connection's. `ClientSession.threadId`, `currentRunId`, `tools` and `state` are gone: a custom agent reads `input.threadId`, `input.runId`, `input.tools` and `input.state`. Code that builds an `AgentInput` itself (a test of an agent or a plugin) passes `threadId` there. `createClientToolExecutor()` takes the run (`input`) instead of the session, and a value of `ClientSession.pendingToolCalls` is a `PendingToolCall` (`{ resolve, run }`), not a function. `RunSpan.popTraceId()` is `RunSpan.traceId`.
- Server: a run's `abortSignal` (also `ctx.abortSignal` of a server tool) is aborted when the run ends, however it ends, with a `RunEnded` reason. Before, it was aborted only by `abort_run` and a disconnect.

### Chat Metadata

Chats can have arbitrary metadata attached to them. This is useful for storing custom data like document types, customer IDs, or any other context that file transformers or your application logic might need.

**Setting metadata when creating a chat:**

```tsx
const { chat } = useAIContext();

// Create a new chat with metadata
await chat.sendMessage('Process this invoice', {
  newChat: true,
  metadata: { documentType: 'invoice', customerId: '12345' }
});
```

**Accessing and updating metadata:**

```tsx
const { chat } = useAIContext();

// Get the current chat (metadata is frozen to prevent accidental mutation)
const currentChat = await chat.get();
console.log(currentChat?.metadata); // { documentType: 'invoice', customerId: '12345' }

// Update the metadata of the chat on screen (merges with existing by default)
await chat.updateMetadata({ processed: true });

// Or replace all metadata
await chat.updateMetadata({ newField: 'value' }, true); // overwrite = true
```
```

### Programmatic Chat Control

You can send messages to the chat programmatically from your application code using `chat.sendMessage()` from `useAIContext()`. This is useful for triggering AI conversations from button clicks, form submissions, or other user interactions.

`chat.sendMessage()` resolves when the message went to the server. A message sent during a run waits for that run to end. **Do not `await` it inside a tool**: a tool runs as part of a run, so the run cannot end before the tool returns, and the tool would wait for itself. Call it without `await` there, and the message goes out after the run. The first call made while a tool is executing logs a warning.

```tsx
import { useAIContext } from '@meetsmore-oss/use-ai-client';

function MyComponent() {
  const { chat } = useAIContext();

  const handleClick = async () => {
    // Send a simple message (opens chat panel automatically)
    await chat.sendMessage('Hello, AI!');
  };

  return <button onClick={handleClick}>Ask AI</button>;
}
```

**Examples:**

```tsx
// Start a fresh conversation
await chat.sendMessage('Let\'s start over', { newChat: true });

// Send with file attachments
const file = document.querySelector('input[type="file"]').files[0];
await chat.sendMessage('Please analyze this file', { attachments: [file] });

// Send without opening the chat panel (background operation)
await chat.sendMessage('Process this in the background', { openChat: false });

// Give the AI context that the chat does not show (e.g. form input collected before the chat)
await chat.sendMessage('Draft a reply', { hiddenText: `Form input: ${JSON.stringify(form)}` });
```

**Hidden text:** `hiddenText` is saved with the message as a `hidden_text` part and sent with later turns of that chat. The built-in chat UI does not show it; a custom `Message` slot should skip `hidden_text` parts.

**Queueing:** If you call `sendMessage` while the AI is still responding, messages are automatically queued and processed one at a time.

**Error Handling:** The function throws an error if not connected to the server. Wrap calls in try/catch for proper error handling:

```tsx
try {
  await chat.sendMessage('Hello!');
} catch (error) {
  console.error('Failed to send message:', error);
}
```

### Error Code Mapping

There are errors which can occur when using LLM APIs, (e.g. rate limiting, overload, etc).
These are defined internally using error codes:

```typescript
/**
 * Error codes sent from server to client.
 * Used to identify specific error types for proper handling and messaging.
 */
export enum ErrorCode {
  /** Error when AI API is experiencing high load (HTTP 529) */
  API_OVERLOADED = 'API_OVERLOADED',
  /** Error when rate limit is exceeded (HTTP 429) */
  RATE_LIMITED = 'RATE_LIMITED',
  /** Generic error for unknown or unexpected errors */
  UNKNOWN_ERROR = 'UNKNOWN_ERROR',
}
```

On the client, you will want to show friendly errors to the user.
By default, there are reasonable messages in English, but if you needed to localize them to another language, you can pass your own mapping of error codes -> strings:

```tsx
import { UseAIProvider } from '@meetsmore-oss/use-ai-client';

root.render(
  <UseAIProvider
    serverUrl="wss://your-server.com"
    errorMessages={{
      API_OVERLOADED: "Le service IA est actuellement surchargé.",
      RATE_LIMITED: "Trop de requêtes.",
      UNKNOWN_ERROR: "Une erreur s'est produite."
    }}
  >
    <App />
  </UseAIProvider>
);
```

### Using the AI directly (without chat UI)

> TODO: This needs to be easier, using the client currently is awkward.

```typescript
const {
  serverUrl,
  connected,
  client,
  tools,    // tools.register(), tools.unregister()
  prompts,  // prompts.update()
  chat,     // chat.currentId, chat.create(), chat.load(), chat.delete(), chat.list(), chat.clear(), chat.sendMessage()
  stopRun,
} = useAIContext();
```

### Custom UI

If you don't like the default UI, you can customize both the floating-action-button and the chat UI itself.

```tsx
import { UseAIProvider } from '@meetsmore-oss/use-ai-client';

root.render(
  <UseAIProvider
    serverUrl="wss://your-server.com"
    CustomButton={MyCustomButton}
    CustomChat={MyCustomChat}
  >
    <App />
  </UseAIProvider>
);
```

For partial customization, override only the built-in chat regions you own.
Every slot receives the built-in UI as `children`: render it to decorate the
default behavior, or omit it to replace that region completely.

```tsx
import type {
  ChatMessageSlotProps,
  ChatComposerSlotProps,
} from '@meetsmore-oss/use-ai-client';

function Message({ message, children }: ChatMessageSlotProps) {
  return <div className={`my-message my-message-${message.role}`}>{children}</div>;
}

function Composer({ input, onInputChange, onSend, canSend }: ChatComposerSlotProps) {
  return (
    <form onSubmit={(event) => { event.preventDefault(); onSend(); }}>
      <textarea value={input} onChange={(event) => onInputChange(event.target.value)} />
      <button disabled={!canSend}>Send</button>
    </form>
  );
}

<UseAIProvider
  serverUrl="wss://your-server.com"
  chatComponents={{ Message, Composer }}
>
  <App />
</UseAIProvider>
```

Available slots are `Header`, `EmptyState`, `Message`, `PendingIndicator`,
`Composer`, `ToolApproval`, and `Disclaimer`. Provider-level `chatComponents` apply to all
chat instances. A specific `<UseAIChat components={...} />` takes precedence.

The `Composer` and `EmptyState` slots get two separate props: `connected` (the connection to
the server) and `chatAcceptsMessages` (a chat is open and no other one is being opened). A
message sent while either is false is rejected, so disable your input on both, as the
built-in ones do.

**Migrating a `CustomChat` from 1.17:** `ChatPanelProps` no longer carries
`streamingText` and `streamingReasoning`, and `ReasoningProps` no longer carries
`streamingText`. The in-flight answer now arrives as `streamingParts`, the
ordered parts of the run. Flatten them with the exported helpers:

```tsx
import {
  getTextFromStreamingParts,
  getReasoningPartsFromStreamingParts,
} from '@meetsmore-oss/use-ai-client';

const streamingText = getTextFromStreamingParts(streamingParts);
const streamingReasoning = getReasoningPartsFromStreamingParts(streamingParts);
```

The answer being streamed goes through `Message` too, as a provisional entry
carrying the id it will be persisted under, so `streaming` tells the two apart.

Each region's built-in implementation is exported as `DefaultHeader`,
`DefaultMessage` and so on, taking exactly the props its slot receives. Reuse
one when only part of a region needs to change:

```tsx
import { DefaultMessage, type ChatMessageSlotProps } from '@meetsmore-oss/use-ai-client';

function Message(props: ChatMessageSlotProps) {
  return (
    <>
      <DefaultMessage {...props} />
      {props.isLast && <Citations />}
    </>
  );
}
```

**Building a custom message body:**

If a custom `Message` slot needs to compose the answer itself, import these
existing building blocks from `@meetsmore-oss/use-ai-client` instead of copying
their implementations:

| Export | Purpose |
| --- | --- |
| `MarkdownContent` | Render a Markdown string passed as `content`. |
| `Reasoning` | Render `reasoningParts` with `theme`, `strings`, and optional `isStreaming`. |
| `getTextFromContent` | Extract persisted text, including transformed-file text, for model/storage round-trips. |
| `getDisplayTextFromContent` | Extract display text, omitting transformed-file text such as large OCR results. |

`MarkdownContentProps` and `ReasoningProps` are also exported. Use the existing
`getTextFromStreamingParts` and `getReasoningPartsFromStreamingParts` helpers
when composing an answer that is still streaming.

A working example of every slot, including a turn rendered as a timeline, lives
in `apps/example` at `/custom-slots-demo`.

**Rendering code blocks by language:**

To draw part of an answer differently without replacing the `Message` slot,
register `chatRenderers` on the provider. A fenced code block whose language is
registered in `codeBlocks` is rendered by your component instead of as code:

````tsx
import { UseAIProvider, type ChatCodeBlockRendererProps } from '@meetsmore-oss/use-ai-client';

// Module level, so the block is not remounted on every streamed token.
function VizBlock({ code }: ChatCodeBlockRendererProps) {
  return <Chart source={code} />;
}

const codeBlocks = { viz: VizBlock };

<UseAIProvider serverUrl="wss://your-server.com" chatRenderers={{ codeBlocks }}>
  <App />
</UseAIProvider>
````

An answer containing ```` ```viz ```` now shows `VizBlock`; other languages keep the
built-in rendering. The renderers also apply inside a custom `Message` slot
that renders `DefaultMessage`, so they combine with other slot overrides.

The component receives `code` and `language`. `code` updates as the answer streams
and may be incomplete; handle partial input in your renderer to draw progressively.
If rendering throws, that block falls back to the built-in code display while the
rest of the answer remains visible. Rendering is retried when the block's code,
language, or registered component changes.

You can disable the floating button and chat UI by passing `null`:

```tsx
import { UseAIProvider } from '@meetsmore-oss/use-ai-client';

root.render(
  <UseAIProvider
    serverUrl="wss://your-server.com"
    CustomButton={null}
    CustomChat={null}
  >
    <App />
  </UseAIProvider>
);
```

**`onOpenChange` Callback:**

Use the `onOpenChange` prop to synchronize the chat panel's open/close state with external UI (e.g., a sidebar). This is called when `sendMessage({ openChat: true })` is used programmatically.

```tsx
const [sidebarOpen, setSidebarOpen] = useState(false);

<UseAIProvider
  serverUrl="ws://localhost:8081"
  renderChat={false}
  onOpenChange={(isOpen) => setSidebarOpen(isOpen)}
>
  <Sidebar isOpen={sidebarOpen}>
    <UseAIChat />
  </Sidebar>
</UseAIProvider>
```

### Slash Commands

Save and reuse common prompts with slash commands:

```tsx
const { savedCommands, saveCommand, deleteCommand } = useAIContext();

// Save a command
await saveCommand({ name: 'review', content: 'Review this code for bugs' });

// Use in chat by typing /review
```

Provide custom storage with `commandRepository`:

```tsx
<UseAIProvider serverUrl="ws://localhost:8081" commandRepository={new MyCommandRepository()}>
```

### File Upload

Enable file uploads in chat:

```tsx
<UseAIProvider
  serverUrl="ws://localhost:8081"
  fileUploadConfig={{
    enabled: true,
    maxFileSize: 10 * 1024 * 1024, // 10MB
    backend: new EmbedFileUploadBackend(), // embeds files as base64
  }}
>
```

### File Transformers

File transformers allow you to preprocess files before sending them to the AI. This is useful for extracting text from PDFs, performing OCR on images, or any other file-to-text conversion.

`transform()` receives an array of files matching the MIME pattern, and returns an array of strings (one per file, same order).

```tsx
import { UseAIProvider, FileTransformer } from '@meetsmore-oss/use-ai-client';

const pdfTransformer: FileTransformer = {
  transform: async (files, context, onProgress) => {
    return Promise.all(files.map(async (file) => {
      const text = await extractTextFromPDF(file);
      return text;
    }));
  }
};

<UseAIProvider
  serverUrl="ws://localhost:8081"
  fileUploadConfig={{
    transformers: {
      'application/pdf': pdfTransformer,      // Exact MIME type match
      'image/*': ocrTransformer,              // Wildcard match for all images
    }
  }}
>
```

**MIME Type Matching:**

When multiple patterns match a file, the most specific one wins:
1. Exact match (`application/pdf`)
2. Partial wildcard (`image/*`)
3. Global wildcard (`*`)

Files matching the same MIME pattern key are grouped together and passed as a single array. For example, two `image/*` files are grouped into one `transform()` call:

```tsx
<UseAIProvider
  fileUploadConfig={{
    transformers: {
      'application/pdf': pdfTransformer,  // PDF files grouped separately
      'image/*': imageTransformer,        // All image files grouped together
    }
  }}
>
```

**Progress Reporting:**

- If `onProgress` is called, the UI shows a progress bar
- If `onProgress` is never called, the UI shows a spinner
- Progress values should be 0-100

**Transformer Context:**

Transformers receive a `context` object containing:
- `chat`: The chat the file is sent from (includes metadata set via `chat.updateMetadata()`)

This allows transformers to access chat metadata (e.g., document type hints). `chat.updateMetadata()` changes the chat on screen: when the user switched chats while the file was processed, a transformer that calls it writes to the chat the user switched to, not to `context.chat`.

### Theme Customization

Customize the chat UI appearance with the `theme` prop (all fields are optional — only override what you need):

```tsx
<UseAIProvider
  serverUrl="ws://localhost:8081"
  theme={{
    primaryColor: '#667eea',
    primaryGradient: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
    backgroundColor: 'white',
    textColor: '#1f2937',
    secondaryTextColor: '#6b7280',
    borderColor: '#e5e7eb',
    onlineColor: '#10b981',
    errorBackground: '#fee2e2',
    errorTextColor: '#dc2626',
    dangerColor: '#ef4444',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  }}
>
```

### Internationalization

Localize all user-facing strings with the `strings` prop (partial objects accepted — only override what you need):

```tsx
<UseAIProvider
  serverUrl="ws://localhost:8081"
  strings={{
    header: {
      aiAssistant: 'AIアシスタント',
      newChat: '新しいチャット',
      online: 'オンライン',
      offline: 'オフライン',
    },
    input: {
      placeholder: 'メッセージを入力...',
      thinking: '考え中',
    },
    toolApproval: {
      title: '確認が必要です',
      approve: '許可',
      reject: '拒否',
    },
  }}
>
```

### Multi-agent Support

When multiple agents are configured, users can select which agent to use:

```tsx
<UseAIProvider
  serverUrl="ws://localhost:8081"
  visibleAgentIds={['claude', 'gpt-4']} // filter visible agents
>
```

```tsx
const { agents } = useAIContext();
// agents.available, agents.default, agents.selected, agents.set(agentId)
```

The selection belongs to the page, not to the connection: it goes to the server with each message, and stays when `serverUrl` changes.

A chat can be bound to one agent when it is created. Every message sent in that chat goes to that agent, whatever the global selection is, including after a reload. Use this instead of choosing the agent from the conversation text:

```tsx
const { chat } = useAIContext();

await chat.create({ agent: 'document-agent' });
// or
await chat.sendMessage('Summarize this file', { newChat: true, agent: 'document-agent', attachments: [file] });
```

Chats created without `agent` follow the global selection. An `agent` in forwarded props, from `forwardedPropsProvider` or from the message, still overrides both. A custom `ChatRepository` must persist the chat's `agent` field.

### Debug Logs

The client does not write debug logs to the browser console by default. Debug logs can contain user data, such as tool arguments, workflow inputs and chat IDs. On a shared machine, the next user can read them in DevTools.

To turn on debug logs, use one of these:

- Set the `debug` prop: `<UseAIProvider serverUrl="..." debug>`.
- Run `localStorage.setItem('use-ai:debug', 'true')` in the browser console.
- Call `setDebugLogging(true)` when you use `UseAIClient` without the provider.

Do not turn on debug logs in production. Warnings and errors are always written. They do not include tool arguments, workflow inputs or message content.

## Server

### 'Batteries included' server

For most use cases, you can just use `@meetsmore-oss/use-ai-server` as-is, and customize only the environment variables:

```bash
# AI Provider (at least one required)
ANTHROPIC_API_KEY=sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
# ANTHROPIC_MODEL=claude-opus-5
# ANTHROPIC_WORKSPACE_ID=wrkspc_xxxxxxxxxxxxxxxxxxxxxxx  # Required for an identity-linked key
# OPENAI_API_KEY=sk-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
# OPENAI_MODEL=gpt-4-turbo

# Remote MCP Server Configuration
# MCP_ENDPOINT_YOURMCPNAME_URL=http://localhost:3002
# MCP_ENDPOINT_YOURMCPNAME_NAMESPACE=yourmcpname  # Optional, defaults to "yourmcpname"
# MCP_ENDPOINT_YOURMCPNAME_TIMEOUT=60000          # Optional, defaults to 30000

# Server Configuration (optional)
# PORT=8081
# LOG_FORMAT=pretty
# LOG_SILENT=true                                     # Disable all logging
# LOG_LLM_CONTENT=true                                # Also log user prompts, AI responses and tool results
# DEBUG=1                                             # Log MCP header values in plaintext (local development only)
# MAX_HTTP_BUFFER_SIZE=10485760                       # Max payload size in bytes
# ALLOWED_ORIGINS=https://app.example.com             # Comma-separated. Refuse connections from other origins

# Langfuse Observability (optional)
# LANGFUSE_PUBLIC_KEY=pk-lf-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
# LANGFUSE_SECRET_KEY=sk-lf-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
# LANGFUSE_BASE_URL=https://cloud.langfuse.com
```

### `UseAIServer`

If you want to integrate the `use-ai` server into your existing server, for example if you don't want to deploy another instance in your infrastructure, or you want to use some capabilities in your existing server, you can use `@meetsmore-oss/use-ai-server` as a library and run an instance of `UseAIServer`:

```typescript
import { UseAIServer, AISDKAgent, FeedbackPlugin } from '@meetsmore-oss/use-ai-server';
import { anthropic } from '@ai-sdk/anthropic';

const server = new UseAIServer({
  port: 8081,
  agents: {
    'claude': new AISDKAgent({
      name: 'Claude',
      annotation: 'Powered by Anthropic', // shown in agent selector UI
      hooks: { loadConfig: () => ({ model: anthropic('claude-opus-5') }) },
    })
  },
  defaultAgent: 'claude',
  transport: 'socketio',  // or 'websocket', see 'Transports'
  allowedOrigins: ['https://app.example.com'], // optional, see 'Origin check'
  plugins: [              // see 'Plugins'
    new FeedbackPlugin()
  ],
  mcpEndpoints: [{        // see 'External MCPs'
    url: 'http://my-app.com/mcp',
    namespace: 'my-app',
    timeout: 30_000,
    toolsCacheTtl: 60_000, // cache tool definitions for 60s
    protocolVersion: '2026-07-28', // optional: send MCP 2026-07-28 request headers and _meta
  }],
});
```

#### Origin check

By default, the server does not check the `Origin` header. CORS does not apply to WebSocket upgrades, so any site can open a connection from its users' browsers.

To refuse connections from other sites, set `allowedOrigins` on `UseAIServer`, or `ALLOWED_ORIGINS` (comma-separated) on the Docker image. The check applies to both transports:

- With `transport: 'socketio'`, the server refuses the handshake (polling or WebSocket) with HTTP 403.
- With `transport: 'websocket'`, the server refuses the upgrade at `/` with HTTP 403.

Each entry must match the `Origin` header exactly: scheme, host and port, with no trailing slash, for example `https://app.example.com`. Browsers always send the `Origin` header on a WebSocket upgrade and on a cross-origin request. But a browser does not send it on a same-origin GET. An example is the first Socket.IO polling handshake when the app and the server share an origin behind a reverse proxy. For a request that has no `Origin` header, the server reads `Sec-Fetch-Site`:

- If `Sec-Fetch-Site` is `same-origin`, the server accepts the request.
- In all other cases, the server refuses the request. This includes a missing header, `same-site`, `cross-site` and `none`.

A page cannot set `Sec-Fetch-Site`, so another site cannot make the browser send `same-origin`. The browser compares the page with the server's own origin, not with `allowedOrigins`. As a result, any page on the server's own origin can connect, even if `allowedOrigins` does not name that origin. Do not serve untrusted content on the same origin as the server.

A non-browser client can send any `Origin` header. The origin check stops other sites in a browser, but it does not replace authentication. Use an auth plugin as well.

### External MCPs

`use-ai` supports providing additional tools using external MCPs, defined by `mcpEndpoints`.
These MCP endpoints should follow the MCP protocol to return a set of tools when called.
They are called over [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http): each response may be `application/json` or a `text/event-stream`. SSE streams are not resumed: if the server closes one before the response, the call fails.

The server will invoke these on start, with a refresh interval to reload them periodically.

To configure these in `@meetsmore-oss/use-ai-server`, you can use the environment variables:

```bash
# MCP_ENDPOINT_YOURMCPNAME_URL=http://localhost:3002
# MCP_ENDPOINT_YOURMCPNAME_NAMESPACE=yourmcpname  # Optional, defaults to "yourmcpname"
# MCP_ENDPOINT_YOURMCPNAME_TIMEOUT=60000          # Optional, defaults to 30000
# MCP_ENDPOINT_YOURMCPNAME_TOOLS_CACHE_TTL=60000  # Optional, cache tool definitions
# MCP_ENDPOINT_YOURMCPNAME_ALLOWED_CLIENT_HEADERS=Authorization,X-API-Key  # Optional, defaults to "Authorization"

# multiple endpoints are supported
# MCP_ENDPOINT_ANOTHERMCP_URL=http://localhost:3003
```

If your MCP tools need auth (e.g. you want to do things on behalf of the user, in the backend), you can use the `@meetsmore-oss/use-ai-client` `forwardedPropsProvider` prop to do that:

```tsx
import { UseAIProvider } from '@meetsmore-oss/use-ai-client';

root.render(
  <UseAIProvider
    serverUrl="ws://localhost:8081"
    forwardedPropsProvider={() => ({
      mcpHeaders: {
        'http://localhost:3002/*': {        // when any URL matching this pattern is called by the server for MCPs....
          headers: { Authorization: `Bearer ${userToken}` },   // add these headers to the request.
        },
      },
      telemetryMetadata: {                  // optional: metadata forwarded to observability (e.g., Langfuse)
        userId: 'user-123',
        sessionId: 'chat-42',               // optional: Langfuse session of the run (default: the socket client id)
      },
    })}
  >
    <App/>
  </UseAIProvider>
);
```

[picomatch](https://github.com/micromatch/picomatch) is used for patterns, so you can use any `picomatch` compatible pattern.

`forwardedPropsProvider` is called with `{ chatId, chat }`, the chat the message is sent from (`chatId` is `null` if no chat is active). The chat is captured when the send starts, so both stay correct if the user switches chats while attachments are processed. With attachments, `chat` is reloaded after they are processed and includes metadata written by file transformers. The run uses the same capture for its thread id, history and agent. For per-chat props, use `chatId` instead of your own "current chat" state:

```tsx
<UseAIProvider
  serverUrl="ws://localhost:8081"
  forwardedPropsProvider={({ chatId }) => ({
    telemetryMetadata: { sessionId: chatId ?? undefined },
  })}
>
```

The flow works like this:

1. [client] The user sends a message to the AI.
2. [client] `use-ai` calls the `mcpHeadersProvider` and passes the full 'header map' to the server.
3. [server] The server prompts the LLM.
4. [LLM] The LLM decides to call a tool.
5. [server] The server checks if the call will use a remote MCP, if it will, it adds the headers matching the URL pattern.

The headers are scoped to the run that sent them. The server only forwards the header names listed in the endpoint's `allowedClientHeaders` (default: `['Authorization']`) and drops the rest. Headers set in the endpoint's `headers` config always win over client headers with the same name.

The client can omit `mcpHeaders`, and then the MCP endpoint is called with only the server-configured `headers`. Do not put a credential with broader access than a single user in `headers` unless every run is authenticated before it reaches the MCP endpoint.

#### `mcpHeaders` patterns must name a domain

The client's patterns decide which configured MCP endpoint gets which headers. The server only uses a pattern that names a domain:

- The pattern has the form `scheme://host[:port][/path]`. The scheme and the path can use globs. If there is no path, the pattern matches only `/`.
- The host is a literal host (`api.example.com`, `localhost`, `127.0.0.1`, `[::1]`), or `*.` followed by a domain (`*.example.com`).
- `*.example.com` matches subdomains at any depth (`a.example.com`, `a.b.example.com`). It does not match `example.com`.
- The domain after `*.` must not be a public suffix, such as `*.jp`, `*.co.jp` or `*.com`.
- The subdomains of the domain after `*.` must not be public suffixes. For example, the Public Suffix List rule `*.kawasaki.jp` makes each `foo.kawasaki.jp` a public suffix, so `*.kawasaki.jp` is not allowed.
- The port is a literal number. If there is no port, the pattern matches only the default port of the scheme.
- No other globs are allowed in the host or the port. For example, `*`, `api*.example.com` and `a.*.example.com` are not allowed.

The server ignores a pattern that breaks these rules. It never sends that pattern's headers, and it logs a warning with the pattern.

This rule exists because the client and the server config change at different times. An operator can add a new MCP endpoint to the server config later, for example a third-party server. A broad pattern such as `*://*/api/mcp` would then send the user's token to that endpoint, and nobody would notice.

Use the exact MCP URL when you can:

```tsx
forwardedPropsProvider={() => ({
  mcpHeaders: {
    // Before (ignored now): '*://*/api/mcp'
    [`${apiUrl}/api/mcp`]: { headers: { Authorization: `Bearer ${token}` } },
  },
})}
```

### Server-Side Tools

Server-side tools execute directly in the server process using `defineServerTool()`. Unlike client tools (which round-trip via Socket.IO) or MCP tools (which call remote HTTP endpoints), server tools are simple function calls with no network overhead.

```typescript
import { UseAIServer, defineServerTool } from '@meetsmore-oss/use-ai-server';
import { z } from 'zod';

const server = new UseAIServer({
  agents: { /* ... */ },
  defaultAgent: 'claude',
  tools: {
    // Without parameters
    getServerTime: defineServerTool(
      'Get the current server time',
      async () => new Date().toISOString(),
      { annotations: { readOnlyHint: true } }
    ),
    // With Zod schema
    addNumbers: defineServerTool(
      'Add two numbers together',
      z.object({ a: z.number(), b: z.number() }),
      async ({ a, b }) => ({ result: a + b }),
      { annotations: { readOnlyHint: true } }
    ),
  },
});
```

**Argument validation:**

Before `execute` runs, proposed or user-edited arguments are parsed with the tool's Zod schema. `execute` receives the parsed value, with any defaults and transforms applied. If parsing fails, the AI gets an error result and `execute` does not run. A tool without parameters gets an empty object schema. For a hand-written `ServerToolConfig` without a Zod schema, the approval flow checks edits against `parameters`.

**Execution Context:**

Server tool execute functions receive a `ServerToolContext` as the second argument, providing access to the current session, app state, run ID, and tool call ID:

```typescript
defineServerTool(
  'Get user-specific data',
  z.object({ key: z.string() }),
  async ({ key }, context) => {
    // context.session   - current client session
    // context.state     - latest app state from client
    // context.runId     - current agent run ID
    // context.toolCallId - this tool call's ID
    return db.get(key);
  }
);
```

| Type       | Defined In       | Executed In      | Use Case                       |
|------------|------------------|------------------|--------------------------------|
| **Server** | Server config    | Server process   | DB queries, internal APIs      |
| **Client** | React components | Browser          | UI state, DOM manipulation     |
| **MCP**    | Remote endpoint  | External service | Third-party integrations       |

### Rate Limiting

`UseAIServer` does not limit how often clients run the agent. Correct limits need to know who the user is and how the server is deployed, and the library knows neither. Put each limit where that is known:

- **Each user**: write a plugin that knows the user. Its `beforeRunAuthorized` hook runs before any external call for the run, and it can return `{ abort: true, message }` to refuse the run (see 'Plugins').
- **Unauthenticated traffic**: put a rate rule in front of the server, for example an AWS WAF rate-based rule or an ingress rate limit. An edge rule counts across all server instances and stops the traffic before it reaches one.
- **Failed sign-ins**: if your auth plugin makes an expensive check, such as a call to an identity provider, count failed attempts in its `beforeRunAuthorized` hook.
- **One run**: in `AISDKAgent`, `maxSteps` bounds the LLM calls in a run to `maxSteps + 1` (the last one writes a summary). A custom agent sets its own bound.

The server does not read `X-Forwarded-For`, because a client can write any value in it.

### Langfuse

[Langfuse](https://langfuse.com/) is an AI observability platform that provides insights into your AI usage.
The `use-ai` `AISDKAgent` supports this out of the box, just set these environment variables:

```bash
LANGFUSE_PUBLIC_KEY='your-langfuse-public-key'
LANGFUSE_SECRET_KEY='your-langfuse-secret-key'
```

### Feedback

Enable thumbs up/down feedback buttons on AI messages to collect user ratings. Feedback is submitted to Langfuse as scores linked to the corresponding trace.

**Server setup:**

The plugin reads Langfuse credentials from `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` environment variables by default.

If these are set, the `FeedbackPlugin` will be enabled automatically.

The plugin accepts feedback only for a trace that a run on the same connection returned in `RUN_STARTED` or `RUN_FINISHED`. Such a run passed your `beforeRunAuthorized` and `beforeRunAgent` hooks, so a client that cannot run cannot write scores. Feedback on an answer from an earlier connection (after a page reload or reconnect) or from another tab is dropped. The text of an answer the user stopped has feedback buttons too. A run that ends without text after its last tool call has none, stopped or not.

**Client setup:**

The built-in chat UI includes feedback buttons automatically when the server has `FeedbackPlugin` enabled.

### Bundled Client Library (optional)

If you have dependency conflicts (e.g. `zod 4.0+`), you can use the bundled version of `@meetsmore-oss/use-ai-client` instead:

```ts
  // Default: tree-shakeable, smaller if you already have deps
  import { useAI, defineTool } from '@meetsmore-oss/use-ai-client';

  // Bundled: self-contained, no zod/socket.io version conflicts
  import { useAI, defineTool } from '@meetsmore-oss/use-ai-client/bundled';
```

Note that this is much larger (206 KB gzipped) than the unbundled dependency (16 KB gzipped).

## Plugins

`@meetsmore-oss/use-ai-server` has a plugin architecture allowing you to extend the AG-UI protocol and add more handlers.

```typescript
export interface UseAIServerPlugin {
  /**
   * Returns the unique identifier for this plugin.
   * Used for logging and debugging purposes.
   *
   * @returns Plugin name (e.g., 'feedback', 'analytics', 'auth')
   */
  getName(): string;

  /**
   * Called when the plugin is registered with the server.
   * Use this to register custom message handlers.
   *
   * @param server - Object with registerMessageHandler method
   */
  registerHandlers(server: {
    registerMessageHandler(type: string, handler: MessageHandler): void;
  }): void;

  /**
   * Optional lifecycle hook called when a client connects.
   *
   * @param session - The newly created client session
   */
  onClientConnect?(session: ClientSession): void;

  /**
   * Optional lifecycle hook called when a client disconnects.
   *
   * @param session - The disconnecting client session
   */
  onClientDisconnect?(session: ClientSession): void;

  /**
   * Optional hook called first for every run, before MCP `tools/list` and attachment resolution.
   * Use this for authentication, so a rejected run causes no outbound requests.
   * Return `{ abort: true, message: '...' }` to block the run.
   * Reassign `input.mcpHeaders` to change the headers sent to MCP endpoints for this run.
   */
  beforeRunAuthorized?(input: BeforeRunAuthorizedInput): Promise<BeforeRunAgentResult | void>;

  /**
   * Optional hook called right before the agent runs, with the built messages and tools.
   * Useful for things like quota enforcement. Runs after MCP `tools/list` and attachment resolution.
   * Return `{ abort: true, message: '...' }` to block the run.
   */
  beforeRunAgent?(input: AgentInput): Promise<BeforeRunAgentResult | void>;
}
```

The built-in `FeedbackPlugin` uses this interface (see 'Feedback').

## Skills

This repository provides an [agent skill](https://agentskills.io/home) for developers building applications with use-ai. The skill includes auto-generated API documentation, allowing AI coding agents to reference it for accurate usage guidance.

You can install the skill with a single command:

```bash
curl -fsSL https://raw.githubusercontent.com/meetsmore/use-ai/main/scripts/install-skill.sh | bash
```

To install a specific version:

```bash
curl -fsSL https://raw.githubusercontent.com/meetsmore/use-ai/main/scripts/install-skill.sh | USE_AI_VERSION=1.7.0 bash
```

This script clones the repository, builds the API docs locally, and installs the skill via `npx skills add`. It requires `git`, `bun`, and `npx` to be installed.

You will be prompted to choose between project-local or global installation.
