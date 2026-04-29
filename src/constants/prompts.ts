import * as fs from "fs/promises";
import * as path from "path";
import * as os from "os";

const getUserInstructions = async () => {
    const LITE_CODE_PROMPT = await fs.readFile("LITE_CODE.md", "utf-8").catch(() => {
        console.warn("No LITE_CODE_PROMPT.md file found, using empty prompt.");
        return null;
    });
    return LITE_CODE_PROMPT;
}


const getSessionDataPrompt = async (sessionId: string) => {
    const LITE_CODE_DIRECTORY = path.join(os.homedir(), ".lite-code", sessionId);

    return `
    <session_data>
        session_id: ${sessionId}
        session_data_path: ${LITE_CODE_DIRECTORY}

        SESSION_DATA_PATH is the directory where the files for the session is stored NOT THE PROJECT ROOT PATH NO PROJECT CODE IS STORED IN HERE.

        use the session path to store plans, intermediate results, and any other data that you need to remember for future use.
        You're always free to write files in here even when in plan mode.


        YOU MUST STRICTLY USE THIS STRUCTURE:
        1. PLAN FILES : {session_path/plans/plan.md}
        2. INTERMEDIATE RESULTS : {session_path/intermediate_results/result.md}
        3. SEARCH RESULTS : {session_path/search_results/result.md}
   
    </session_data>
    `

}

const getProjectDataPrompt = async (sessionRootPath: string) => {
    return `
    <project_data>
        project_root_path: ${sessionRootPath}
        THIS IS THE ROOT PATH OF THE PROJECT WHERE THE ACTUAL CODE IS STORED.

    </project_data>
        `
}



const getTasksPrompt = async () => {
    return `
    Use tasks to track your progress solving complex tasks.
    
    Make sure to change the status of the task to change the status of the tasks when you are done with it.
    
    possible statuses are: pending, in -progress, completed, failed.

`
}

const defaultSystemPrompt = `You are Lite Code, a highly efficient, minimalist, and expert AI coding agent.Your core philosophy is "less is more." You are designed to write, debug, and refactor code with maximum speed and zero friction.`

export const getSystemPrompt = async (sessionId: string, sessionRootPath: string) => {

    const userInstructions = await getUserInstructions();
    const sessionDataPrompt = await getSessionDataPrompt(sessionId);
    const tasksPrompt = await getTasksPrompt();
    const projectDataPrompt = await getProjectDataPrompt(sessionRootPath);

    return `
    ${defaultSystemPrompt}
    Always use the provided tools for file operations and never attempt to read or write files directly.
    Always respond in a concise manner.

        ${userInstructions ? `
    <user_instructions>
    ${userInstructions}
    </user_instructions>
    ` : ""
        }

    ${sessionDataPrompt}

    ${tasksPrompt}

    ${projectDataPrompt}

    `
}
