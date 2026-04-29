import { runCommand } from "./cmd-tools.js";
import {
  appendFile,
  createDirectory,
  deleteFile,
  fileExists,
  listDirectory,
  readFile,
  writeFile,
} from "./file-tools.js";
import { createTask, updateTask, getTasks } from "./tasks-tools.js";
import { switchAgentMode } from "./agent-tools.js";
import { grep } from "./grep-tool.js";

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
            description: 'The relative or absolute path to check'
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
  }
];



type ToolHandler = (args: Record<string, string>) => Promise<string>;


const handlers: Map<string, ToolHandler> = new Map([
  ["read_file", ({ filePath }) => readFile(filePath!)],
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
  ["grep", async ({ pattern, directory, recursive }) => grep(pattern!, directory as string, recursive as "true" | "false")]
]);

export async function dispatchTool(name: string, args: Record<string, string>): Promise<string> {
  const handler = handlers.get(name);
  if (!handler) {
    return `There's no tool named ${name}`;
  }
  return await handler(args);
}