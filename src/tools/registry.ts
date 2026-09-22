import { getShellToolHandlers, getAllShellToolDefinitions } from "./shell/index.js";
import {
  fileToolHandlers,
  getAllFileToolDefinitions,
} from "./file-tools/index.js";
import {
  getSubagentToolHandlers,
  getAllSubagentToolDefinitions,
} from "./subagent/index.js";
import { createTask, updateTask, getTasks } from "./tasks-tools.js";
import { switchAgentMode } from "./agent-tools.js";
import { grep } from "./grep-tool.js";
import getToolPreview, { type ToolPreview } from "./utils/getToolPreview.js";
import { sessionStore } from "../state/SessionProvider.js";

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, any>;
      required?: string[];
    };
  };
}

export interface ToolContext {
  agentId?: string;
  agentRole?: string;
}


export const tools: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'create_task',
      description: 'Creates a task for the user to complete.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'The name of the task'
          },
          description: {
            type: 'string',
            description: 'The description of the task'
          }
        },
        required: ['name', 'description']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_task',
      description: 'Updates a task with the given id.',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: 'The id of the task'
          },
          updates: {
            type: 'object',
            description: 'The updates to apply to the task'
          }
        },
        required: ['id', 'updates']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_tasks',
      description: 'Gets all tasks for the current session.',
      parameters: {
        type: 'object',
        properties: {},
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'switch_agent_mode',
      description: 'Switches the agent mode between plan and build mode.',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            description: 'The mode to switch to. Can be "plan" or "build".'
          }
        },
        required: ['mode']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'grep',
      description: `Searches for a regex pattern in files using JavaScript RegExp syntax. Returns the first 100 matches.
      
      Automatically excludes node_modules, .git, dist, and other common build/cache directories.
      `,
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'A JavaScript-compatible regular expression pattern to search for'
          },
          directory: {
            type: 'string',
            description: 'The file or directory path to search in. Relative paths are resolved from the project root.'
          },
          recursive: {
            type: 'boolean',
            description: 'Whether to search recursively into subdirectories (default: true)'
          },
          caseInsensitive: {
            type: 'boolean',
            description: 'Whether to perform a case-insensitive search (default: false)'
          }
        },
        required: ['pattern']
      }
    }
  },
];

const TOOL_RISK = {
  read_file: "none",
  write_file: "high",
  edit_file: "high",
  list_directory: "none",
  create_directory: "medium",
  delete_file: "high",
  file_exists: "none",
  run_shell: "high",
  manage_shell: "none",
  list_shell: "none",
  create_task: "none",
  update_task: "none",
  get_tasks: "none",
  switch_agent_mode: "high",
  grep: "none",
  dispatch_subagent: "medium",
  get_subagent_results: "none",
  abort_subagent: "none",
}


export type ConfirmationCallback = (
  toolName: string,
  args: Record<string, any>,
  preview: ToolPreview,
) => Promise<boolean>




type ToolHandler = (args: Record<string, any>, ctx: ToolContext) => Promise<string>;


const handlers = new Map<string, ToolHandler>([
  ...Object.entries(fileToolHandlers),
  ...Object.entries(getSubagentToolHandlers(getTools)),
  ...Object.entries(getShellToolHandlers()),
  ["create_task", ({ name, description }) => createTask(name!, description!)],
  ["update_task", async ({ id, updates }) => (await updateTask(id!, typeof updates === 'string' ? JSON.parse(updates) : updates)) ?? "Task not found"],
  ["get_tasks", () => getTasks()!],
  ["switch_agent_mode", async ({ mode }) => switchAgentMode(mode as "plan" | "build")],
  ["grep", async ({ pattern, directory, recursive, caseInsensitive }) => {
    const isRecursive = recursive !== false && recursive !== 'false';
    const isCaseInsensitive = caseInsensitive === true || caseInsensitive === 'true';
    return grep(pattern!, directory as string, isRecursive, isCaseInsensitive);
  }],
]);

export async function dispatchTool(
  name: string,
  args: Record<string, any>,
  ctx: ToolContext,
  confirm?: ConfirmationCallback
): Promise<string> {
  const riskLevel = TOOL_RISK[name as keyof typeof TOOL_RISK];
  const preview = getToolPreview(name, args)
  const session = sessionStore.getSnapshot()
  if (riskLevel !== "none" && !session?.settings.autoAcceptEdits && confirm) {
    const confirmation = await confirm(name, args, preview);
    if (!confirmation) {
      return "Tool execution cancelled by user";
    }
  }
  const handler = handlers.get(name);
  if (!handler) {
    return `There's no tool named ${name}`;
  }
  return await handler(args, ctx);
}

export async function getTools(): Promise<ToolDefinition[]> {
  const fileTools = await getAllFileToolDefinitions();
  const subagentTools = await getAllSubagentToolDefinitions();
  const shellTools = await getAllShellToolDefinitions();
  return [...tools, ...fileTools, ...subagentTools, ...shellTools];
}