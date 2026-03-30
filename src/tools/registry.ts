import { runSubAgent } from "./ai-tools.js";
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


export const tools : ToolDefinition[] = [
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
      name: 'run_sub_agent',
      description: 'Runs a sub-agent with the given message and returns its response. Use this to delegate tasks to specialized agents.',
      parameters: {
        type: 'object',
        properties: {
          message: {
            type: 'string',
            description: 'The message to send to the sub-agent'
          }
        },
        required: ['message']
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
  }
];



type ToolHandler = (args: Record<string, string>) => Promise<string>;


const handlers: Map<string, ToolHandler> = new Map([
    ["read_file", ({filePath}) => readFile(filePath!)],
    ["write_file", ({filePath, content}) => writeFile(filePath!, content!)],
  ["append_file", ({filePath, content}) => appendFile(filePath!, content!)],
  ["list_directory", ({dirPath}) => listDirectory(dirPath!)],
  ["create_directory", ({dirPath}) => createDirectory(dirPath!)],
  ["delete_file", ({filePath}) => deleteFile(filePath!)],
  ["file_exists", ({filePath}) => fileExists(filePath!)],
    ["run_sub_agent", ({message}) => runSubAgent(message!)],
    ["run_command", ({command}) => runCommand(command!)]
]);

export async function dispatchTool(name: string, args: Record<string, string>) : Promise<string> {
    const handler = handlers.get(name);
    if (!handler) {
        throw new Error(`Unknown tool: ${name}`);
    }
    return await handler(args);
}