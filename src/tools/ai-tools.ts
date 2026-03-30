import { Ollama } from "ollama";
import chalk from "chalk";

const ollama = new Ollama()

export async function runSubAgent(message: string) : Promise<string> {
  console.log(chalk.green("Running sub-agent..."));
  const subAgentResponse = await ollama.chat({
    model: "olmoe:latest",
    messages: [
      { role: "system", content: "You are a helpful assistant that provides information about the weather." },
      { role: "user", content: message }
    ],
  });
  return subAgentResponse.message.content;
}