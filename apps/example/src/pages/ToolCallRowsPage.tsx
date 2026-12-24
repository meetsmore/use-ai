import React, { useState } from 'react';
import { UseAIChat, UseAIProvider, defineTool, useAI } from '@meetsmore-oss/use-ai-client';
import { z } from 'zod';
import { CollapsibleCode } from '../components/CollapsibleCode';
import { docStyles } from '../styles/docStyles';

const purpose = z.string().describe('What this call does, in a few words for the user, e.g. "Search open jobs"');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Question {
  text: string;
  answer: (value: string) => void;
}

function JobTools() {
  const [question, setQuestion] = useState<Question | null>(null);

  useAI({
    invisible: true,
    suggestions: ['Search the open jobs, archive the first one, then ask me what to do next'],
    tools: {
      searchJobs: defineTool(
        'Search jobs',
        z.object({ purpose }),
        async () => {
          await wait(2000);
          return { jobs: ['Kitchen repair', 'Roof check'] };
        },
        { callLabel: (input) => input.purpose }
      ),
      archiveJob: defineTool(
        'Archive a job. It always fails, to show a failed row',
        z.object({ purpose }),
        () => ({ success: false, error: 'The job is locked' }),
        { callLabel: (input) => input.purpose }
      ),
      deleteJob: defineTool('Delete a job', () => ({ success: true }), {
        annotations: { title: 'Delete the job', destructiveHint: true },
      }),
      refresh: defineTool('Refresh the list. It has neither a callLabel nor a title', () => ({ success: true })),
      askUser: defineTool(
        'Ask the user a question',
        z.object({ text: z.string() }),
        (input, ctx) =>
          new Promise((resolve) => {
            const answer = (value: string) => {
              setQuestion(null);
              resolve({ answer: value });
            };
            ctx.signal.addEventListener('abort', () => answer(''), { once: true });
            setQuestion({ text: input.text, answer });
          }),
        { callLabel: false }
      ),
    },
  });

  if (!question) return null;
  return (
    <div style={docStyles.contextCard} data-testid="question-card">
      <p style={docStyles.text}>{question.text}</p>
      <button onClick={() => question.answer('yes')}>Yes</button>
    </div>
  );
}

export default function ToolCallRowsPage() {
  return (
    <UseAIProvider serverUrl="ws://localhost:8081" renderChat={false}>
      <div style={docStyles.container}>
        <h1 style={docStyles.title}>Tool Call Rows</h1>

        <div style={docStyles.infoCard}>
          <p style={docStyles.text}>
            Each tool call is one line in the answer, where it was made. The text comes from the tool's{' '}
            <code style={docStyles.code}>callLabel</code>, then its title, then a fixed phrase. It never shows the
            tool's name. <code style={docStyles.code}>callLabel: false</code> shows no row, for a tool that draws its
            own UI, like the question card here.
          </p>
          <CollapsibleCode>
{`const searchJobs = defineTool(
  'Search jobs',
  z.object({
    query: z.string(),
    purpose: z.string().describe('What this call does, in a few words for the user'),
  }),
  (input) => search(input.query),
  { callLabel: (input) => input.purpose }
);

const askUser = defineTool('Ask the user', schema, showQuestionCard, { callLabel: false });`}
          </CollapsibleCode>
        </div>

        <JobTools />
        <div style={styles.chat} data-testid="tool-call-rows-chat">
          <UseAIChat />
        </div>
      </div>
    </UseAIProvider>
  );
}

const styles: Record<string, React.CSSProperties> = {
  chat: {
    width: '340px',
    height: '640px',
    border: '1px solid #e5e7eb',
    overflow: 'hidden',
  },
};
