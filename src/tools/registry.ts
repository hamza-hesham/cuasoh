import { runCommand } from "./cmd-tools.js";
import {
  appendFile,
  createDirectory,
  deleteFile,
  fileExists,
  listDirectory,
  readFile,
  writeFile,
  insertFile,
} from "./file-tools.js";
import { createTask, updateTask, getTasks } from "./tasks-tools.js";
import { switchAgentMode } from "./agent-tools.js";
import { grep } from "./grep-tool.js";
import { runSubAgent } from "./subagent/subagent.js";
import getToolPreview from "./utils/getToolPreview.js";
import { sessionStore } from "../state/SessionProvider.js";
import type { ChatMessage } from "../providers/types.js";
import type { SubAgentState } from "../state/UIProvider.js";

export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, { type: string; description: string }>;
      required?: string[];
    };
  };
}

type ToolContext = {
  subAgentState?: (state: SubAgentState | ((prev: SubAgentState) => SubAgentState)) => void;
}


export const tools: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Reads the contents of a local file. Use this to inspect code before answering.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'The relative or absolute path to the file'
          }
        },
        required: ['filePath']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Writes content to a local file.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'The relative or absolute path to the file'
          },
          content: {
            type: 'string',
            description: 'The content to write to the file'
          }
        },
        required: ['filePath', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'insert_file',
      description: 'Inserts content into a local file at a specific position.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'The relative or absolute path to the file'
          },
          content: {
            type: 'string',
            description: 'The content to insert into the file'
          },
          position: {
            type: 'number',
            description: 'The line number (1-indexed) to insert the content at. Lines are 1-indexed, so 1 means insert at the beginning of the file.'
          }
        },
        required: ['filePath', 'content', 'position']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'append_file',
      description: 'Appends content to a local file without replacing existing content.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'The relative or absolute path to the file'
          },
          content: {
            type: 'string',
            description: 'The content to append to the file'
          }
        },
        required: ['filePath', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_directory',
      description: 'Lists files and folders inside a directory.',
      parameters: {
        type: 'object',
        properties: {
          dirPath: {
            type: 'string',
            description: 'The relative or absolute path to the directory'
          }
        },
        required: ['dirPath']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_directory',
      description: 'Creates a directory recursively if it does not exist.',
      parameters: {
        type: 'object',
        properties: {
          dirPath: {
            type: 'string',
            description: 'The relative or absolute path to the directory'
          }
        },
        required: ['dirPath']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Deletes a file from the local filesystem.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'The relative or absolute path to the file'
          }
        },
        required: ['filePath']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'file_exists',
      description: 'Checks whether a file or directory exists. Returns true or false as text.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'The relative or absolute path to the file'
          }
        },
        required: ['filePath']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: "Runs a shell command on the user's machine and returns the standard output and standard error. Use this to execute terminal commands as requested. Do NOT use interactive commands or anything that requires user input.",
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'The terminal command to execute'
          }
        },
        required: ['command']
      }
    }
  },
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
      description: `Searches for a pattern in files. Returns the first 100 matches.
      
      IMPORTANT: 
      - Use the recursive flag when searching in a directory.
      `,
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'The pattern to search for'
          },
          directory: {
            type: 'string',
            description: 'The directory to search in'
          },
          recursive: {
            type: 'boolean',
            description: 'Whether to search recursively'
          }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'sub_agent',
      description: `Delegates a task to a specialized sub-agent. Use this instead of doing the work yourself.

        AVAILABLE TYPES:

          scout — Inspects the codebase and writes project conventions to the guidelines file.
                  Invoke before writing any code that must follow project conventions.
                  The scout reads files, infers patterns, and writes guidelines.
                  You must not do this yourself.

        WHEN TO INVOKE:
          • Before writing any UI component, page, or layout → invoke a scout
          • Before any database query, schema, or migration → invoke a scout
          • Any time the guidelines file is missing or incomplete

        WAIT for the sub-agent to finish and read its final message before proceeding.
        If it reports an error or missing conventions, stop and surface the issue to the user.`,
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            description: `The sub-agent type. Currently supported: "scout"`
          },
          prompt: {
            type: 'string',
            description: `A single, self-contained instruction for the sub-agent.
            Include: what convention type to resolve (e.g. "forms", "modals", "data queries")
            and any context it cannot infer from the codebase alone.
            Do not include conversation history or your own reasoning.
            Example: "Resolve conventions for form components in this Next.js project."`
          }
        },
        required: ['type', 'prompt']
      }
    }
  }
];

// Need a more robust risk system later
const TOOL_RISK = {
  read_file: "none",
  write_file: "high",
  insert_file: "high",
  append_file: "high",
  list_directory: "none",
  create_directory: "medium",
  delete_file: "high",
  file_exists: "none",
  run_command: "high",
  create_task: "none",
  update_task: "none",
  get_tasks: "none",
  switch_agent_mode: "high",
  grep: "none",
  sub_agent: "none"
}


export type ConfirmationCallback = (
  toolName: string,
  args: Record<string, string>,
  preview: Record<string, string>,
) => Promise<boolean>




type ToolHandler = (args: Record<string, string>, ctx: ToolContext) => Promise<string>;


const handlers = new Map<string, ToolHandler>([
  ["read_file", ({ filePath }) => readFile(filePath!)],
  ["insert_file", ({ filePath, content, position }) => insertFile(filePath!, content!, parseInt(position!))],
  ["write_file", ({ filePath, content }) => writeFile(filePath!, content!)],
  ["append_file", ({ filePath, content }) => appendFile(filePath!, content!)],
  ["list_directory", ({ dirPath }) => listDirectory(dirPath!)],
  ["create_directory", ({ dirPath }) => createDirectory(dirPath!)],
  ["delete_file", ({ filePath }) => deleteFile(filePath!)],
  ["file_exists", ({ filePath }) => fileExists(filePath!)],
  ["run_command", ({ command }) => runCommand(command!)],
  ["create_task", ({ name, description }) => createTask(name!, description!)],
  ["update_task", async ({ id, updates }) => (await updateTask(id!, JSON.parse(updates!))) ?? "Task not found"],
  ["get_tasks", () => getTasks()!],
  ["switch_agent_mode", async ({ mode }) => switchAgentMode(mode as "plan" | "build")],
  ["grep", async ({ pattern, directory, recursive }) => grep(pattern!, directory as string, recursive as "true" | "false")],
  ["sub_agent", async ({ type, prompt }, ctx) => (await runSubAgent(type as any, prompt || "", ctx)) || ""]
]);

export async function dispatchTool(
  name: string,
  args: Record<string, string>,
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