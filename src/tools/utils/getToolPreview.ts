import path from "path"

export default function getToolPreview(tool: string, args: Record<string, any>): Record<string, string> {
    try {
        const lines = args.content?.split('\n')
        switch (tool) {
            case 'write_file':
                return {
                    title: `Writing to file: ${args.filePath}`,
                    lang: path.extname(args.filePath!),
                    content: lines?.join('\n')!
                }
            case 'edit_file': {
                let diffText = "";
                try {
                    const diffs = typeof args.diff === 'string' ? JSON.parse(args.diff) : args.diff;
                    if (Array.isArray(diffs)) {
                        diffText = diffs.map((d: any) => {
                            if (!d || typeof d !== 'object') return "";
                            const oldLines = (d.oldContent || "").split("\n").map((line: any) => `- ${line}`);
                            const newLines = (d.newContent || "").split("\n").map((line: any) => `+ ${line}`);
                            return [
                                ...oldLines,
                                ...newLines
                            ].join('\n');
                        }).filter(Boolean).join('\n\n').trim();
                    }
                } catch {
                    diffText = String(args.diff || "");
                }
                return {
                    title: `Editing file: ${args.filePath}`,
                    lang: path.extname(args.filePath || ""),
                    content: diffText
                }
            }

            case 'create_directory':
                return {
                    title: `Creating directory: ${args.dirPath}`,
                    content: ""
                }

            case 'delete_file':
                return {
                    title: `Deleting file: ${args.filePath}`,
                    content: ""
                }
            case 'run_command':
                return {
                    title: `Running command: ${args.command}`,
                    content: ""
                };
            default:
                return {
                    title: `Unknown tool: ${tool}`,
                    content: ""
                }
        }
    } catch (error) {
        return {
            title: `Error getting tool preview: ${error}`,
            content: ""
        }
    }
}