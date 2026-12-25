# Chat lifecycle

What the client guarantees about chats and runs when the chat repository is slow, fails or
is replaced. This page says what is guaranteed. How it is kept is in the code, and the tests
are next to it (`packages/client/src/providers/useAIProvider.chat*.test.tsx`,
`providers/chat/*.test.ts`).

The aim is small: the main path works, and the other paths do no harm. Nothing is rescued
for the user automatically. When something cannot go on, it ends, the user is told where
that matters, and the user does it again.

## One owner for each thing

Everything that has a lifetime belongs to one owner:

- What belongs to a thing ends with it.
- A thing belongs to what it was started under, not to what is current when a result comes back.
- A result that comes back after its owner ended changes nothing.

For new code, ask: who owns this, and what happens to it when its owner ends?

| Thing | Starts | Ends |
|---|---|---|
| Connection | The provider mounts, or the server URL becomes another one | The server URL becomes another one, or the provider unmounts |
| What the server said about itself (its agents, whether it takes feedback) | The server says it | Its connection ends |
| Repository in use | The provider mounts, or `chatRepository` becomes another instance | `chatRepository` becomes another instance, or the provider unmounts or is hidden by a Suspense boundary |
| Chat in memory, a save, what a file transformer returned | It is made | It is done, or its repository is not in use anymore |
| Switch | `chat.load()` or `chat.create()` is called | It is applied, or a later switch is asked for |
| Run | A message is accepted for a chat | It finishes or fails, is stopped (U6), or its connection is lost (U7) |
| What a run has on the page (tools at work, approvals, what it streamed, the progress of its files) | The run starts | The run ends |

A run belongs to one chat and to one connection, and ends when either does. A connection
and a repository in use do not belong to each other: either can be replaced while the other
stays.

The tools and prompts that components registered and the agent the user selected live as
long as the page. Nothing keeps a copy of them: they are read when something is sent.

## Replacing the repository

In normal use a provider has one repository from mount to unmount. `chatRepository` can
become another instance for a migration or an upgrade (the same user moves from
`localStorage` to a server). The provider then starts again with the new one (R1). It is
not a way to switch repositories and keep work: what was not saved is lost. For another
user or tenant, mount the provider again (give it a `key`), so that nothing of the previous
one is left in the page.

## Rules

The numbers are referred to from code and tests.

### Repository

- **R1. Replacing the repository starts again.** Nothing of the old repository is shown or goes on: its run is stopped (U6), what it had not saved is dropped, and the chat UI is mounted again. A function of `chat` handed out before rejects with "The chat was closed" (a message: as not added), also when it was called before and is answered afterwards. A function that returns nothing does nothing. Not so when the repository is the same one and only React started the provider's effects again (StrictMode after the first mount, a Suspense boundary that shows the provider again): a function handed out before is then answered by the scope made in place of the closed one, so a chat that a child opens in a mount-only effect is opened.
- **R2. The writes to one chat run one at a time, in order.**

### Chat

- **C1. A change is shown first and saved in the background.** Nothing on screen waits for the repository.
- **C2. The repository's copy of a chat is the chat in memory, or an older state of it.** Once every save has finished they are equal.
- **C3. A failed save loses nothing.** The chat stays on screen, `chat.saveStatus` is `'error'`, and `chat.retrySave()` or the next change saves it.
- **C4. A new chat is in memory only until its first message.** It is not listed, and deleting it asks nothing of the repository.
- **C5. A chat that is being deleted is gone for the user at once.** It leaves the screen, is not listed, cannot be loaded and is not written.
- **C6. A delete that fails loses nothing.** `chat.delete()` rejects, and the chat is listed and can be loaded again, with what was added meanwhile. It is not put back on screen.

### Screen

- **S1. While `chat.status` is `'ready'`, one chat is displayed**: it is in memory, is not being deleted, and the messages on screen are its messages.
- **S2. Deleting the displayed chat displays a new chat in its place at once.**
- **S3. Of the switches the user asked for, the one asked for last is applied**, whatever order the repository answers in.
- **S4. The first chat, and the chat that replaces a deleted one, were not asked for by the user.** A chat the user asked for comes after them.
- **S5. A start that fails is reported and can be tried again.** `chat.status` is `'error'`; a message is rejected and does not start it again.

### Run

- **U1. One run is in flight at a time.** A message sent during a run waits for it to end.
- **U2. A run belongs to one chat, chosen when the run starts.** Its message, steps and answer are saved there, whatever is displayed when they arrive.
- **U3. The history of a run is its chat's messages in memory when the run starts.**
- **U4. A message is in a chat once, or the caller gets it back.** A send that fails before its message was added rejects with an error `isMessageNotAdded()` recognizes. A message that was added gets an answer, an error or a notice under it, except when its repository is replaced (R1).
- **U5. An event from the server changes only the run it is about.** Only an event that names the run in flight is taken. Any other is dropped: of another run, of a stopped run, without a run id, or with no run in flight.
- **U6. A run that is stopped ends at once.** The user stops it (`stopRun()`), or its chat is deleted or its repository is replaced. The server is told (`abort_run`) and nothing waits for its answer. No tool is called for the run afterwards, a tool at work is told to stop (`ctx.signal`), and its approvals are gone. A run the user stopped keeps what it had answered, with a notice under it.
- **U7. A run ends when its connection is lost**, also when the connection is given up for another server URL. A message that is in the chat gets an error under it.
- **U8. A run ends once, and saves nothing afterwards.**
- **U9. Every run ends, and then the next message goes out**, however the run ended.

## Decisions

Choices. Another choice would also fit the rules.

- **A message goes to the chat displayed when it goes out**, not the one displayed when it was sent. It waits for a run in flight (U1) and for nothing else.
- **A message does not wait for a chat.** Sent while no chat is open, or while `chat.load()` is opening one, it is rejected as not added and the user sends it again. The built-in chat disables its input meanwhile (`chatAcceptsMessages`). `sendMessage({ newChat: true })` has its own chat and is not affected.
- **`sendMessage({ newChat: true })` opens its chat when the message can go out.** During a run it waits for the run first: the chat on screen and the run's approvals stay until then.
- **`chat.create()` and `chat.load()` do not wait for the first chat.** The start stops when it finds a chat open.
- **A run whose chat is deleted loses what it was answering.** If the delete fails, the chat has the message and an error under it, not the partial answer.
- **A stop before the run went out rejects its send** with an error named `AbortError`. Not yet in the chat, the message goes back to the input.
- **`chat.updateMetadata()` changes the displayed chat only.**
- **`chat.list()` does not wait for saves.** A chat with a save that is waiting or failed is listed as it is in memory.
- **What is not saved when the repository is replaced is lost.** Keep the repository while `chat.saveStatus` is not `'saved'` if the changes matter.

## What the rules depend on

- **The server puts `runId` on every event.** Deploy the server before the client: the events of an older server name no run, so the client drops them all.
- **The server ends every run it was sent**, or the connection closes. Otherwise the run holds back every later message, until the user stops it.
- **`forwardedPropsProvider` and file transformers return.** A send waits for them.
- **A client tool does not await `sendMessage()`.** The message waits for the tool's own run to end. Called without `await` it goes out after the run; the first such call logs a warning.
- **The repository answers.** While `loadChat` or the first `listChats` has not settled, messages are rejected. There is no timeout.
- **A failed `saveChat` stored nothing**, and **`deleteChat` of an unknown id resolves.**

## Not covered

Known, and left as they are:

- Clearing the chat of a run in flight: the answer is added to the cleared chat.
- A file transformer that calls `chat.updateMetadata()` after the user switched chats writes to the chat on screen.
- Two tabs with the same repository overwrite each other's saves.
- A tool call that has not reached `STEP_FINISHED` when its run ends is not saved, except for a run the user stopped.
- What the server does with a run after `abort_run`: a tool it was running may still finish there.
- The `RUN_ERROR` the server sends when it could not handle a message (a `tool_result`, feedback) has no run id, so it is dropped (U5) and the run goes on.
- `LocalStorageChatRepository` at its limit of 20 chats can remove the open chat from storage.
- A chat UI made with `renderChat={false}` clears its own state when the repository changes (`scopeKey` in the chat context).

## Where the code is

Each object lives as long as the thing it is named for, uses no React, and is dropped as a
whole. In `packages/client/src/`:

| File | Object | Lives as long as | Rules |
|---|---|---|---|
| `providers/connection/connection.ts` | `Connection` | the connection to one server URL | U7 |
| `client.ts` | `UseAIClient` | its `Connection`; holds the run on the wire | U5 |
| `providers/chat/repositoryScope.ts` | `RepositoryScope` | one repository instance in use; has the send and the gate of `chat`'s functions | R1, U1, U3, U4, U9 |
| `providers/chat/chatStore.ts` | `ChatStore` | its scope | C, S |
| `providers/chat/chatWriteQueue.ts` | `ChatWriteQueue` | its store | R2 |
| `providers/chat/messageQueue.ts` | `MessageQueue` | its scope | |
| `providers/chat/chatRun.ts` | `ChatRun` | one run; `end(reason)` is its one end | U2, U5, U6, U8 |
| `providers/chat/runStream.ts` | `RunStream` | its run | U5, U7 |
| `providers/chat/runToolCalls.ts` | `RunToolCalls` | its run | U6 |

`hooks/useRepositoryScope.ts` and `hooks/useConnection.ts` tie the scope and the connection
to React: when each is made and closed is in their comments. `hooks/useToolRegistry.ts`,
`hooks/usePromptState.ts` and `hooks/useAgentSelection.ts` have what lives as long as the page.
