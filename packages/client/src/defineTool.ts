import { z } from 'zod';
import type { ToolDefinition, ToolAnnotations } from '@meetsmore-oss/use-ai-core';

// Re-export ToolAnnotations for convenience
export type { ToolAnnotations };

/**
 * Context provided to tool execution functions.
 * Allows tools to dynamically request user approval at runtime.
 */
export interface ToolExecutionContext {
  /**
   * Id of this tool call, the same `toolCallId` the chat's tool call part
   * (`ChatStreamingPart`) carries. Use it to connect the
   * call to what the chat shows for it, e.g. to resolve a question with the
   * answer the user picks in the question's card.
   * @example "toolu_01abc123"
   */
  toolCallId: string;
  /**
   * Aborted when the run this call belongs to ends: stopped by the user,
   * failed, disconnected or finished. A tool that waits on the user should
   * stop waiting then: what it returns afterwards is dropped, as the run is
   * over (after a user stop the call is recorded as aborted).
   *
   * @example
   * ```typescript
   * const askUser = defineTool(
   *   'Ask the user to pick one option',
   *   z.object({ options: z.array(z.string()) }),
   *   (input, ctx) => new Promise((resolve) => {
   *     // The run may have ended before the tool started.
   *     if (ctx.signal.aborted) return resolve({ aborted: true });
   *     // The signal also aborts when an answered run finishes normally,
   *     // so stop listening once the user has answered.
   *     const onAbort = () => {
   *       questions.close(ctx.toolCallId);
   *       resolve({ aborted: true });
   *     };
   *     ctx.signal.addEventListener('abort', onAbort, { once: true });
   *     questions.open(ctx.toolCallId, input.options, (answer) => {
   *       ctx.signal.removeEventListener('abort', onAbort);
   *       resolve({ answer });
   *     });
   *   })
   * );
   * ```
   */
  signal: AbortSignal;
  /**
   * Request user approval during tool execution.
   * Use this for conditional approval based on runtime values
   * (e.g., API endpoint, input values, computed risk).
   *
   * If the run ends before the user answers (stopped, failed, disconnected),
   * this resolves with `{ approved: false }` and `ctx.signal` is already
   * aborted: check `ctx.signal.aborted` to tell that apart from a rejection.
   *
   * @param input - Approval request details
   * @returns Promise resolving with approval decision
   *
   * @example
   * ```typescript
   * const callApi = defineTool(
   *   'Call an external API',
   *   z.object({ url: z.string() }),
   *   async (input, ctx) => {
   *     if (input.url.includes('production')) {
   *       const { approved } = await ctx.requestApproval({
   *         message: `This will call production API: ${input.url}`,
   *       });
   *       if (!approved) return { error: 'User rejected the action' };
   *     }
   *     return fetch(input.url);
   *   }
   * );
   * ```
   */
  requestApproval(input: {
    message: string;
    metadata?: Record<string, unknown>;
  }): Promise<{ approved: boolean; reason?: string }>;
}

/**
 * Options for configuring tool behavior.
 *
 * @template TInput - The tool's validated input
 */
export interface ToolOptions<TInput = unknown> {
  /** MCP-aligned annotations for tool behavior hints */
  annotations?: ToolAnnotations;
  /**
   * What the row for a call of this tool says in the chat. Return a short
   * phrase for what the call does, e.g. `'Search open jobs'`. `strings.toolCall`
   * turns it into the text for each status, e.g. "Search open jobs (failed)".
   * `false` shows no row, for a tool that draws its own UI.
   *
   * The row uses `annotations.title`, then `strings.toolCall.fallbackLabel`,
   * when this is not set or has nothing to say: the arguments are still
   * arriving or do not match the schema, or it returned nothing or threw.
   *
   * @example
   * ```typescript
   * // The AI writes the phrase, in the user's language.
   * const searchJobs = defineTool(
   *   'Search jobs',
   *   z.object({
   *     query: z.string(),
   *     purpose: z.string().describe('What this call does, in a few words for the user'),
   *   }),
   *   (input) => search(input.query),
   *   { callLabel: (input) => input.purpose }
   * );
   * ```
   */
  callLabel?: false | ((input: TInput) => string | undefined);
}

/**
 * JSON Schema representation type (simplified)
 */
interface JSONSchema {
  type?: string;
  properties?: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean | Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * A tool definition with validation schema and execution function.
 * Created by the `defineTool` function and used to define tools that the AI can call.
 *
 * @template T - The Zod schema type for validating tool input
 */
export interface DefinedTool<T extends z.ZodType> {
  /** Human-readable description of what the tool does */
  description: string;
  /** JSON Schema representation of the input schema */
  _jsonSchema: JSONSchema;
  /** Zod schema for validating input */
  _zodSchema: T;
  /** The function to execute when the tool is called */
  fn: (input: z.infer<T>, ctx: ToolExecutionContext) => unknown | Promise<unknown>;
  /** Configuration options for the tool */
  _options: ToolOptions<z.infer<T>>;
  /** Converts this tool to a ToolDefinition for registration with the server */
  _toToolDefinition: (name: string) => ToolDefinition;
  /** Validates input and executes the tool function */
  _execute: (input: unknown, ctx: ToolExecutionContext) => Promise<unknown>;
}

/**
 * Defines a tool with no input parameters that can be called by the AI.
 *
 * @template TReturn - The return type of the tool function
 * @param description - Human-readable description of what the tool does
 * @param fn - The function to execute when the tool is called
 * @param options - Optional configuration for the tool
 * @returns A DefinedTool that can be registered with useAI
 *
 * @example
 * ```typescript
 * const getCurrentTime = defineTool(
 *   'Get the current time',
 *   () => new Date().toISOString()
 * );
 * ```
 */
export function defineTool<TReturn>(
  description: string,
  fn: (ctx: ToolExecutionContext) => TReturn | Promise<TReturn>,
  options?: ToolOptions
): DefinedTool<z.ZodObject<{}>>;

/**
 * Defines a tool with typed input parameters that can be called by the AI.
 *
 * @template TSchema - The Zod schema type for validating input
 * @param description - Human-readable description of what the tool does
 * @param schema - Zod schema defining the tool's input parameters
 * @param fn - The function to execute when the tool is called
 * @param options - Optional configuration for the tool
 * @returns A DefinedTool that can be registered with useAI
 *
 * @example
 * ```typescript
 * import { defineTool } from '@meetsmore-oss/use-ai-client';
 * import { z } from 'zod';
 *
 * const addTodo = defineTool(
 *   'Add a new todo item',
 *   z.object({ text: z.string() }),
 *   (input) => {
 *     todos.push({ id: Date.now(), text: input.text, completed: false });
 *     return { success: true };
 *   }
 * );
 * ```
 */
export function defineTool<TSchema extends z.ZodType>(
  description: string,
  schema: TSchema,
  fn: (input: z.infer<TSchema>, ctx: ToolExecutionContext) => unknown | Promise<unknown>,
  options?: ToolOptions<z.infer<TSchema>>
): DefinedTool<TSchema>;

/**
 * @internal
 * Implementation of defineTool that handles both overloads
 */
export function defineTool<T extends z.ZodType>(
  description: string,
  schemaOrFn: T | ((ctx: ToolExecutionContext) => unknown),
  fnOrOptions?: ((input: z.infer<T>, ctx: ToolExecutionContext) => unknown | Promise<unknown>) | ToolOptions<z.infer<T>>,
  options?: ToolOptions<z.infer<T>>
): DefinedTool<T> {
  const isNoParamFunction = typeof schemaOrFn === 'function';
  const schema = (isNoParamFunction ? z.object({}) : schemaOrFn) as T;

  let actualFn: (input: z.infer<T>, ctx: ToolExecutionContext) => unknown | Promise<unknown>;
  let actualOptions: ToolOptions<z.infer<T>>;

  if (isNoParamFunction) {
    // Wrap no-param function: user writes (ctx?) => ..., we adapt to (input, ctx) => ...
    const noParamFn = schemaOrFn as (ctx: ToolExecutionContext) => unknown | Promise<unknown>;
    actualFn = (_input: z.infer<T>, ctx: ToolExecutionContext) => noParamFn(ctx);
    actualOptions = (fnOrOptions as ToolOptions<z.infer<T>>) || {};
  } else {
    actualFn = fnOrOptions as (input: z.infer<T>, ctx: ToolExecutionContext) => unknown | Promise<unknown>;
    actualOptions = options || {};
  }

  const jsonSchema = z.toJSONSchema(schema) as JSONSchema;

  return {
    description,
    _jsonSchema: jsonSchema,
    _zodSchema: schema,
    fn: actualFn,
    _options: actualOptions,

    _toToolDefinition(name: string): ToolDefinition {
      const parameters: {
        type: 'object';
        properties: Record<string, unknown>;
        required?: string[];
        additionalProperties?: boolean | Record<string, unknown>;
      } = {
        type: 'object',
        properties: (this._jsonSchema.properties || {}) as Record<string, unknown>,
      };

      if (this._jsonSchema.required && this._jsonSchema.required.length > 0) {
        parameters.required = this._jsonSchema.required;
      }

      if (this._jsonSchema.additionalProperties !== undefined) {
        parameters.additionalProperties = this._jsonSchema.additionalProperties as boolean | Record<string, unknown>;
      }

      const toolDef: ToolDefinition = {
        name,
        description,
        parameters,
      };

      // Pass through annotations if present
      if (this._options.annotations) {
        toolDef.annotations = this._options.annotations;
      }

      return toolDef;
    },

    async _execute(input: unknown, ctx: ToolExecutionContext) {
      const validated = this._zodSchema.parse(input);
      return await actualFn(validated, ctx);
    },
  };
}

/**
 * A collection of named tools.
 * Used to register multiple tools with the useAI hook.
 */
export type ToolsDefinition = Record<string, DefinedTool<z.ZodType>>;

/**
 * Converts a ToolsDefinition to an array of ToolDefinition objects.
 *
 * @param tools - The tools to convert
 * @returns Array of tool definitions suitable for server registration
 * @internal
 */
export function convertToolsToDefinitions(tools: ToolsDefinition): ToolDefinition[] {
  return Object.entries(tools).map(([name, tool]) => tool._toToolDefinition(name));
}

/**
 * Executes a defined tool by name with the provided input.
 *
 * @param tools - The collection of available tools
 * @param toolName - The name of the tool to execute
 * @param input - The input parameters for the tool
 * @returns The result of executing the tool
 * @throws Error if the tool is not found
 * @internal
 */
export async function executeDefinedTool(
  tools: ToolsDefinition,
  toolName: string,
  input: unknown,
  ctx: ToolExecutionContext
): Promise<unknown> {
  const tool = tools[toolName];
  if (!tool) {
    throw new Error(`Tool "${toolName}" is not available`);
  }
  return await tool._execute(input, ctx);
}
