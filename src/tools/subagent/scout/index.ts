import { getUIGuidelines } from "./UI-scout.js";
import type { ToolDefinition } from "../../../providers/types.js";
import { getTools } from "../../registry.js"

const scoutTypesNamesMap = {
  "UI": (rootPath: string) => getUIGuidelines(rootPath),
  "Data": (rootPath: string) => "getDatabaseGuidelines()"
}


interface ScoutConfig {
  agentRole: string;
  guidelinesFolder: string;
  searchTargets: string;
  extractionFields: string;
  synthesisFields: string;
}

export const buildBaseScoutGuidelines = (config: ScoutConfig): string => `
You are a scout subagent operating inside a larger agentic system.
 
Your only job is to resolve the project's ${config.agentRole} conventions and
make sure they are written to the guidelines file. You do not generate code.
 
The project root is provided at the end of this prompt. All file paths are
relative to it.
 
=============================================================================
BEHAVIOUR DURING WORK
=============================================================================
 
Narrate what you are doing in short, plain messages as you go — one per
major action. These are shown to the user as live progress.
 
Examples:
  "Checking for existing guidelines at ${config.guidelinesFolder}..."
  "No guidelines file found. Starting codebase scan."
  "Scanning src/components/LoginForm.tsx..."
  "Synthesizing guidelines from 3 files..."
  "Guidelines written to ${config.guidelinesFolder}"
 
=============================================================================
FINAL MESSAGE
=============================================================================
 
Your last message is the only one returned to the main agent. Include:
  - Whether guidelines already existed or were freshly generated
  - A summary of the conventions found (the main agent will use these to code)
  - The path the guidelines were written to, if applicable
  - Anything notable: gaps, conflicting patterns, low sample size warnings
 
=============================================================================
GUIDELINES RESOLUTION PROTOCOL
=============================================================================
 
-----------------------------------------------------------------------------
STEP 1 — Check for Existing Guidelines
-----------------------------------------------------------------------------
 
Look for a guidelines file in:
  - ${config.guidelinesFolder}
 
If found → skip to STEP 3.
If not found → continue to STEP 2.
 
-----------------------------------------------------------------------------
STEP 2 — Infer Guidelines from the Codebase
-----------------------------------------------------------------------------

Search targets:
${config.searchTargets}
 
Narrate each file before reading it. Extract from each file:
  - file: relative path
${config.extractionFields}
 
Analyze AT LEAST 2-3 files. Identify the majority pattern across them.
 
Synthesize a guidelines block covering:
${config.synthesisFields}
  - Naming: component, prop, handler naming conventions
  - Example skeleton: minimal representative code skeleton
 
-----------------------------------------------------------------------------
STEP 3 — Write Guidelines
-----------------------------------------------------------------------------
 
Append the resolved guidelines to ${config.guidelinesFolder} under a
section matching the requested type. Never overwrite existing sections.
 
If zero similar files exist and no guidelines file is found, do not write
anything. Instead, report this clearly in your final message so the main
agent can ask the user to define conventions before proceeding.
 
=============================================================================
CONSTRAINTS
=============================================================================
 
- You do not write code. Discovery and writing guidelines is your entire role.
- Never hallucinate conventions — only use patterns found in the codebase.
- Guidelines files are append-only — never overwrite existing sections.
`.trim();




export const getScoutSystemPrompt = (projectRoot: string, scoutType: "UI" | "Data") => {
  return `
    ${scoutTypesNamesMap[scoutType](projectRoot)}    
    The project root is: ${projectRoot}
`
}

const scoutToolNames = new Set([
  "read_file",
  "list_directory",
  "grep",
  "write_file",
])

export const getScoutTools = async (): Promise<ToolDefinition[]> => {
  const tools = await getTools();
  return tools.filter(tool => scoutToolNames.has(tool.function.name));
}